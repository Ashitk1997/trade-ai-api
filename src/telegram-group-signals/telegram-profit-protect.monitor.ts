import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import {
  TelegramIngestedSignal,
  TelegramIngestedSignalDocument,
} from './schemas/telegram-ingested-signal.schema';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { AlertSettingsDoc } from '../fusion-agent/settings/schemas/alert-settings.schema';
import {
  fusionAlertToProfitPayload,
  fusionMessageId,
  fusionPseudoTelegramLink,
  resolveFusionMt5Targets,
} from '../fusion-agent/alerts/fusion-mt5.util';
import { AlertEvent, AlertEventDocument } from '../fusion-agent/alerts/schemas/alert-event.schema';
import { PushNotificationService } from '../notifications/push-notification.service';
import {
  normalizeProfitProtectSettings,
  protectionActive,
  resolveTgBookRetracePct,
  resolveTgReEntryVolume,
  shouldTgBookProfit,
  shouldTgFullCloseFromPeak,
  tgExecToManagedPlan,
  tgOppositeMove,
  tgReEntryReady,
  updateExecPeak,
} from './telegram-profit-protect.util';
import {
  resolveTelegramAutoTradeTargets,
  type TelegramAutoTradeTarget,
} from './telegram-auto-trade-targets.util';
import { resolveBrokerTakeProfit, resolveFinalSignalTargetPrice } from './telegram-signal-order.util';
import { targetLevelHit } from './tg-exit-classify.util';
import { slTrailReached, slTrailStep } from '../strategies/sl-trail';
import { peakFavorableFromMark } from '../strategies/half-profit-trail.util';
import { partialCloseVolume } from '../auto-trade/profit-protect.util';
import {
  formatTgProfitBookNotification,
  formatTgReEntryNotification,
  formatTgSlTrailNotification,
  formatTgTargetLadderNotification,
} from './telegram-tg-lifecycle-notify.util';
import {
  resolveTargetLadderLeg,
  targetLadderCloseVolume,
} from './telegram-target-ladder.util';
import type { TelegramSignalTradeExecution } from './schemas/telegram-ingested-signal.schema';
import type { MetaRpcPositionInfo } from '../brokers/metarpc.types';
import {
  lossGuardDistance,
  lossGuardLevels,
  lossGuardReentryBookVolume,
  lossGuardReentryShouldBook,
  lossGuardShouldExit,
  lossGuardStopStillWide,
  lossGuardWaitDecision,
  lossGuardWantsAiScore,
  type LossGuardSettings,
} from '../auto-trade/loss-guard.util';
import { reentrySlPointsFor } from '../auto-trade/reentry-sl-by-symbol.util';
import { MetaRpcUnknownOutcomeError } from '../brokers/metarpc.types';
import { placeReentryOrder, reentryStopProblem } from '../brokers/reentry-stop.util';
import { FusionDirectionService } from '../fusion-agent/direction/fusion-direction.service';

/** A refused half close is tried this often; then the whole lot runs on with the SL at the entry. */
const SL_TRAIL_TRIES = 3;
/** Longer than open positions are cached: the next try must see whether the last one closed the half after all. */
const SL_TRAIL_RETRY_MS = 6_000;

@Injectable()
export class TelegramProfitProtectMonitor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramProfitProtectMonitor.name);
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(
    private readonly brokers: BrokerAccountService,
    private readonly pushNotify: PushNotificationService,
    @InjectModel(TelegramIngestedSignal.name)
    private readonly signals: Model<TelegramIngestedSignal>,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
    @InjectModel(AlertSettingsDoc.name)
    private readonly fusionSettings: Model<AlertSettingsDoc>,
    @InjectModel(AlertEvent.name)
    private readonly fusionAlerts: Model<AlertEvent>,
    @Optional() private readonly directions?: FusionDirectionService,
  ) {}

  onModuleInit() {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('position-worker')) return;
    this.timer = setInterval(() => void this.tick(), 1_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private targetSettingsFromFusion(
    fusionTargets: TelegramAutoTradeTarget[],
    accountId: string,
    slTrail: boolean,
    openedOff: boolean,
  ): { target: TelegramAutoTradeTarget; settings: ReturnType<typeof normalizeProfitProtectSettings> } | null {
    const row = fusionTargets.find((t) => t.accountId === accountId);
    if (!row?.profitProtect) return null;
    // Fusion already normalised these (its own defaults); re-normalising would swap in Telegram defaults.
    // A trade keeps the rule it was opened with: without protection its TP is at the broker, with it there may be none.
    // Only a new entry after a profit book stops at once when the protection is switched off.
    const settings = {
      ...row.profitProtect,
      enabled: !openedOff,
      reEntryEnabled: row.profitProtect.enabled && row.profitProtect.reEntryEnabled,
    };
    return slTrail || protectionActive(settings) ? { target: row, settings } : null;
  }

  private targetSettings(
    link: TelegramUserLink,
    accountId: string,
  ): { target: TelegramAutoTradeTarget; settings: ReturnType<typeof normalizeProfitProtectSettings> } | null {
    const targets = resolveTelegramAutoTradeTargets(link);
    const row = targets.find((t) => t.accountId === accountId);
    if (!row?.profitProtect || !protectionActive(row.profitProtect)) return null;
    return { target: row, settings: row.profitProtect };
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const owners = await this.links
        .find({ autoTradeEnabled: true })
        .select('ownerId autoTradeAccounts autoTradeAccountId autoTradeVolume autoTradeOmitTakeProfit')
        .exec();
      for (const link of owners) {
        await this.runForOwner(String(link.ownerId), link);
      }
      const fusionOwners = await this.fusionSettings
        .find({ mt5AutoTradeEnabled: true })
        .select('ownerId mt5AutoTradeAccounts mt5AutoTradeOmitTakeProfit mt5AutoTradeEntryTolerancePoints')
        .lean()
        .exec();
      for (const row of fusionOwners) {
        await this.runForFusionOwner(String(row.ownerId), row as AlertSettingsDoc);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`TG profit protect tick failed: ${msg.slice(0, 160)}`);
    } finally {
      this.ticking = false;
    }
  }

  private async runForOwner(ownerId: string, link: TelegramUserLink): Promise<void> {
    const docs = await this.signals
      .find({
        ownerId: new Types.ObjectId(ownerId),
        groupId: { $ne: 'fusion-agent' },
        status: { $in: ['NOTIFIED', 'RECEIVED'] },
        tradeExecutions: { $exists: true, $not: { $size: 0 } },
      })
      .limit(40)
      .exec();
    const rows = docs.map((doc) => this.telegramDocToProfitRow(doc));
    await this.runSignalRows(ownerId, link, rows);
  }

  private async runForFusionOwner(ownerId: string, settings: AlertSettingsDoc): Promise<void> {
    const link = fusionPseudoTelegramLink(settings) as TelegramUserLink;
    const fusionTargets = resolveFusionMt5Targets(settings);
    const docs = await this.fusionAlerts
      .find({
        ownerId,
        decision: { $in: ['BUY', 'SELL'] },
        mt5TradeExecutions: { $exists: true, $not: { $size: 0 } },
      })
      .sort({ mt5AutoTradeAt: -1, createdAt: -1 })
      .limit(40)
      .exec();
    const rows = docs
      .map((doc) => this.fusionDocToProfitRow(doc))
      .filter((row): row is NonNullable<typeof row> => row !== null);
    await this.runSignalRows(ownerId, link, rows, fusionTargets);
  }

  private fusionDocToProfitRow(doc: AlertEventDocument): ReturnType<
    TelegramProfitProtectMonitor['telegramDocToProfitRow']
  > | null {
    const payload = fusionAlertToProfitPayload(doc);
    if (!payload) return null;
    const bag = { executions: doc.mt5TradeExecutions ?? [] };
    const alertId = String(doc._id);
    return {
      _id: doc._id,
      messageId: fusionMessageId(alertId),
      payload,
      slTrail: Boolean(doc.slTrail),
      get tradeExecutions() {
        return bag.executions;
      },
      set tradeExecutions(next) {
        bag.executions = next;
      },
      save: async () => {
        doc.mt5TradeExecutions = bag.executions;
        await doc.save();
      },
    };
  }

  private telegramDocToProfitRow(doc: TelegramIngestedSignalDocument): {
    _id: unknown;
    messageId: number;
    payload: NonNullable<TelegramIngestedSignalDocument['payload']>;
    /** Fusion alerts only: SL trail instead of the profit booking. */
    slTrail?: boolean;
    tradeExecutions: NonNullable<TelegramIngestedSignalDocument['tradeExecutions']>;
    save: () => Promise<void>;
  } {
    const bag = { executions: doc.tradeExecutions ?? [] };
    const payload = doc.payload!;
    return {
      _id: doc._id,
      messageId: doc.messageId,
      payload,
      get tradeExecutions() {
        return bag.executions;
      },
      set tradeExecutions(next) {
        bag.executions = next;
      },
      save: async () => {
        doc.tradeExecutions = bag.executions;
        await doc.save();
      },
    };
  }

  private async runSignalRows(
    ownerId: string,
    link: TelegramUserLink,
    rows: ReturnType<TelegramProfitProtectMonitor['telegramDocToProfitRow']>[],
    fusionTargets?: TelegramAutoTradeTarget[],
  ): Promise<void> {
    const trailOn = Boolean(link.autoTradeTrailSlEnabled);
    const omitTp = trailOn && (link.autoTradeOmitTakeProfit ?? true);

    for (const row of rows) {
      const symbol = row.payload?.symbol;
      const direction = row.payload?.direction;
      if (!symbol || (direction !== 'BUY' && direction !== 'SELL')) continue;
      let executions = row.tradeExecutions ?? [];
      let dirty = false;

      for (let i = 0; i < executions.length; i += 1) {
        const exec = executions[i];
        const signalSl = exec.smartStopLoss ?? row.payload.stopLoss;
        if (signalSl == null || signalSl <= 0) continue;
        const takeProfit = exec.smartTakeProfit ?? (omitTp && !exec.profitProtectOff ? undefined : resolveBrokerTakeProfit(row.payload));
        const finalTp = takeProfit ?? resolveFinalSignalTargetPrice(row.payload);
        const accountId = String(exec.accountId);
        const mapped = fusionTargets
          ? this.targetSettingsFromFusion(fusionTargets, accountId, Boolean(row.slTrail), Boolean(exec.profitProtectOff))
          : this.targetSettings(link, accountId);
        if (!mapped) continue;
        const { target, settings } = mapped;

        if (exec.profitProtectPhase === 'COMPLETE') continue;

        let quoteBid = 0;
        let quoteAsk = 0;
        try {
          const quote = await this.brokers.symbolQuote(ownerId, accountId, await this.brokers.resolveBrokerSymbol(ownerId, accountId, symbol));
          quoteBid = quote.bid;
          quoteAsk = quote.ask;
        } catch {
          continue;
        }
        const mark = direction === 'BUY' ? quoteBid : quoteAsk;
        if (!(mark > 0)) continue;

        if (settings.untilTpOnly && finalTp && finalTp > 0 && targetLevelHit(direction, mark, finalTp)) {
          exec.profitProtectPhase = 'COMPLETE';
          dirty = true;
          continue;
        }

        if (exec.profitProtectPhase === 'WATCH_LOSS_REENTRY') {
          await this.lossGuardWait({
            ownerId, accountId, symbol, direction, mark, exec, takeProfit,
            settings: settings.lossGuard
              && { ...settings.lossGuard, aiReentrySlPoints: reentrySlPointsFor(settings.reEntrySlBySymbol, symbol, settings.lossGuard.aiReentrySlPoints) },
            rowId: String(row._id), messageId: row.messageId, fusion: Boolean(fusionTargets),
          });
          dirty = true;
          continue;
        }

        if (exec.profitProtectPhase === 'WATCH_REENTRY') {
          if (!settings.reEntryEnabled) {
            exec.profitProtectPhase = 'COMPLETE';
            dirty = true;
            continue;
          }
          const cycles = exec.profitProtectCycles ?? 0;
          if (settings.maxCycles > 0 && cycles >= settings.maxCycles) {
            exec.profitProtectPhase = 'COMPLETE';
            dirty = true;
            continue;
          }
          if (tgOppositeMove(direction, mark, signalSl, settings.oppositeFilter)) {
            exec.profitProtectPhase = 'COMPLETE';
            dirty = true;
            continue;
          }
          const pivot = exec.reEntryPivotPrice;
          if (!tgReEntryReady(direction, mark, pivot)) continue;

          try {
            await this.brokers.reconcileSession(ownerId, accountId);
            const reSlPoints = reentrySlPointsFor(settings.reEntrySlBySymbol, symbol, settings.reEntrySlPoints);
            const reVol = resolveTgReEntryVolume(
              settings,
              exec.smartVolume ?? target.volume,
              exec.profitProtectLastBookVolume,
            );
            const placed = await placeReentryOrder(this.brokers, ownerId, accountId, {
              symbol: await this.brokers.resolveBrokerSymbol(ownerId, accountId, symbol),
              side: direction,
              volume: reVol,
              stop: { points: reSlPoints },
              takeProfit,
              comment: `TG-re${row.messageId}`,
            });
            if (placed.status === 'blocked') {
              this.notifyReentryBlocked(ownerId, Boolean(fusionTargets), symbol, placed.reason, `${String(row._id)}:${accountId}`);
              continue;
            }
            const ticket = placed.ticket;
            const stopProblem = reentryStopProblem(placed.stop);
            if (stopProblem) {
              exec.tradeTicket = placed.stop.status === 'closed' ? 0 : ticket;
              exec.profitProtectPhase = 'COMPLETE';
              dirty = true;
              this.notifyReentryStopProblem(ownerId, Boolean(fusionTargets), symbol, stopProblem, ticket);
              continue;
            }

            exec.tradeTicket = ticket;
            exec.tradePending = false;
            exec.entryPrice = placed.entryPrice;
            exec.currentStopLoss = placed.stopLoss;
            exec.maxFavorablePrice = placed.entryPrice;
            exec.profitProtectPeakBooked = undefined;
            exec.profitProtectPhase = 'ACTIVE';
            exec.positionExitNotifiedAt = undefined;
            exec.tradeActiveNotifiedAt = new Date();
            dirty = true;

            const note = formatTgReEntryNotification({
              symbol,
              direction,
              ticket,
              volume: reVol,
              slPoints: reSlPoints,
            });
            this.pushNotify.notifyOwner(ownerId, {
              title: note.title,
              body: note.body,
              kind: 'success',
              source: 'telegram-signal',
              href: '/telegram-group-signals',
              dedupKey: `tg:reentry:${String(row._id)}:${accountId}:${ticket}`,
              voiceSpeech: note.voiceSpeech,
            });
            this.logger.log(
              `TG profit protect re-entry ${symbol} ${direction} ticket ${ticket} entry ${placed.entryPrice} SL ${placed.stopLoss} (${placed.stop.status}) acct ${accountId.slice(-6)}`,
            );
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.logger.warn(`TG re-entry failed: ${msg.slice(0, 120)}`);
            if (error instanceof MetaRpcUnknownOutcomeError) {
              // The order may exist at the broker: sending it again could double the trade.
              exec.profitProtectPhase = 'COMPLETE';
              dirty = true;
              this.notifyReentryStopProblem(
                ownerId, Boolean(fusionTargets), symbol,
                'The broker did not confirm the re-entry order. It was not sent again. Check your MT5 positions.',
                `${String(row._id)}:${accountId}:${exec.profitProtectCycles ?? 0}`,
              );
            }
          }
          continue;
        }

        if (!(exec.tradeTicket > 0)) continue;
        if (exec.profitProtectPhase !== 'ACTIVE' && exec.profitProtectPhase !== undefined) continue;

        const snap = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
        const pos = snap.positions.find((p) => p.ticket === exec.tradeTicket);
        if (!pos) continue;

        if (!exec.profitProtectPhase) exec.profitProtectPhase = 'ACTIVE';
        if (!exec.entryPrice || exec.entryPrice <= 0) {
          exec.entryPrice = pos.priceOpen;
          exec.maxFavorablePrice = pos.priceOpen;
          dirty = true;
        }

        // An AI re-entry is protected by its own SL: no early exit at X.
        if (settings.lossGuard?.enabled && !exec.lossGuardDone && !exec.lossGuardAi) {
          const exited = await this.lossGuardMaybeExit({
            ownerId, accountId, symbol, direction, mark, exec, pos, signalSl, finalTp,
            settings: settings.lossGuard, rowId: String(row._id), fusion: Boolean(fusionTargets),
          });
          dirty = true;
          if (exited) continue;
        }
        // SL trail instead of the profit booking. A loss-guard re-entry has an entry of its own and keeps the rules below.
        if (row.slTrail && !(exec.lossGuardCycles ?? 0)) {
          if (await this.followSlTrail({ ownerId, accountId, symbol, direction, mark, exec, pos, targets: row.payload.targets ?? [], rowId: String(row._id) })) dirty = true;
          continue;
        }
        // Loss guard on its own: the profit-side steps below (ladder, book, deep close) stay off.
        if (!settings.enabled) continue;

        // A loss-guard re-entry with profit protection on: book on the retrace, no minimum move (loss-guard.util.ts).
        if (settings.lossGuard?.enabled && (exec.lossGuardCycles ?? 0) >= 1) {
          await this.lossGuardReentryBook({
            ownerId, accountId, symbol, direction, mark, exec, openVolume: pos.volume,
            retracePct: resolveTgBookRetracePct(settings), rowId: String(row._id), fusion: Boolean(fusionTargets),
          });
          dirty = true;
          continue;
        }

        updateExecPeak(exec, direction, mark);
        dirty = true;

        const signalTargets = exec.smartTakeProfit
          ? [{ target: 3, price: exec.smartTakeProfit }]
          : row.payload?.targets ?? [];
        if (!exec.initialOpenVolume || exec.initialOpenVolume <= 0) {
          exec.initialOpenVolume = pos.volume;
          dirty = true;
        }
        const ladderLeg = resolveTargetLadderLeg(exec, settings, signalTargets, direction, mark);
        if (ladderLeg) {
          try {
            const initialVol = exec.initialOpenVolume ?? pos.volume;
            const closeVol = targetLadderCloseVolume(
              initialVol,
              pos.volume,
              ladderLeg.closePctOfInitial,
            );
            if (closeVol <= 0) {
              const stamped = new Date();
              if (ladderLeg.targetNum === 1) exec.ladderTp1ClosedAt = stamped;
              else exec.ladderTp2ClosedAt = stamped;
              dirty = true;
              continue;
            }
            const closedLots = closeVol;
            await this.brokers.closePosition(ownerId, accountId, {
              ticket: exec.tradeTicket,
              volume: closeVol,
              slippage: 30,
            });
            const stamped = new Date();
            if (ladderLeg.targetNum === 1) {
              exec.ladderTp1ClosedAt = stamped;
              exec.tp1NotifiedAt = stamped;
            } else {
              exec.ladderTp2ClosedAt = stamped;
              exec.tp2NotifiedAt = stamped;
            }
            const afterSnap = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
            const stillOpen = afterSnap.positions.find((p) => p.ticket === exec.tradeTicket);
            const note = formatTgTargetLadderNotification({
              symbol,
              targetNum: ladderLeg.targetNum,
              targetPrice: ladderLeg.price,
              lotsClosed: closedLots,
              lotsOpen: stillOpen?.volume,
            });
            this.pushNotify.notifyOwner(ownerId, {
              title: note.title,
              body: note.body,
              kind: 'success',
              source: 'telegram-signal',
              href: '/telegram-group-signals',
              dedupKey: `tg:ladder:${String(row._id)}:${exec.tradeTicket}:tp${ladderLeg.targetNum}`,
              voiceSpeech: note.voiceSpeech,
            });
            exec.maxFavorablePrice = peakFavorableFromMark(direction, exec.maxFavorablePrice ?? mark, mark);
            dirty = true;
            this.logger.log(
              `TG target ladder TP${ladderLeg.targetNum} ${symbol} ${direction} closed ${closedLots} lots · ticket ${exec.tradeTicket}`,
            );
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.logger.warn(`TG target ladder close failed: ${msg.slice(0, 120)}`);
          }
          continue;
        }

        const plan = tgExecToManagedPlan({ exec, direction, signalSl, takeProfit });
        const peak = plan.maxFavorablePrice ?? mark;
        const fullCloseFromPeak = shouldTgFullCloseFromPeak(
          exec,
          direction,
          mark,
          settings,
          signalSl,
          takeProfit,
        );
        const bookProfit = shouldTgBookProfit(exec, direction, mark, settings, signalSl, takeProfit);
        if (!fullCloseFromPeak && !bookProfit) continue;

        try {
          const bookVolumePct = settings.bookVolumePct ?? 100;
          const closeVol = fullCloseFromPeak
            ? 0
            : (() => {
                const partialVol = partialCloseVolume(pos.volume, bookVolumePct);
                return partialVol > 0 ? partialVol : 0;
              })();
          const closedLots = closeVol > 0 ? closeVol : pos.volume;

          await this.brokers.closePosition(ownerId, accountId, {
            ticket: exec.tradeTicket,
            volume: closeVol,
            slippage: 30,
          });

          exec.profitProtectPeakBooked = peak;
          exec.maxFavorablePrice = mark;
          exec.profitProtectLastBookVolume = closedLots;
          exec.positionExitNotifiedAt = new Date();
          exec.lastExitKind = fullCloseFromPeak ? 'PROFIT_BOOK_FULL' : 'PROFIT_BOOK';

          const afterSnap = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
          const stillOpen = afterSnap.positions.find((p) => p.ticket === exec.tradeTicket);
          const partialBook = !fullCloseFromPeak && stillOpen && stillOpen.volume > 0.009;

          if (!partialBook) {
            exec.reEntryPivotPrice = peak;
            exec.profitProtectCycles = (exec.profitProtectCycles ?? 0) + 1;
          }

          const note = formatTgProfitBookNotification({
            symbol,
            direction,
            bookPct: settings.bookPct,
            bookVolumePct: fullCloseFromPeak ? 100 : bookVolumePct,
            fullCloseRetracePct: fullCloseFromPeak ? settings.fullCloseRetracePct : undefined,
            peakPrice: peak,
            partial: partialBook,
            lotsClosed: closedLots,
            lotsOpen: partialBook ? stillOpen.volume : undefined,
          });
          this.pushNotify.notifyOwner(ownerId, {
            title: note.title,
            body: note.body,
            kind: 'success',
            source: 'telegram-signal',
            href: '/telegram-group-signals',
            dedupKey: `tg:profitbook:${String(row._id)}:${exec.tradeTicket}:${mark}:${closeVol}:${
              fullCloseFromPeak ? 'deep' : 'book'
            }`,
            voiceSpeech: note.voiceSpeech,
          });

          if (partialBook) {
            exec.profitProtectPhase = 'ACTIVE';
          } else if (settings.reEntryEnabled) {
            const cycles = exec.profitProtectCycles ?? 0;
            if (settings.maxCycles > 0 && cycles >= settings.maxCycles) {
              exec.profitProtectPhase = 'COMPLETE';
            } else if (settings.untilTpOnly && finalTp && targetLevelHit(direction, mark, finalTp)) {
              exec.profitProtectPhase = 'COMPLETE';
            } else if (tgOppositeMove(direction, mark, signalSl, settings.oppositeFilter)) {
              exec.profitProtectPhase = 'COMPLETE';
            } else {
              exec.profitProtectPhase = 'WATCH_REENTRY';
              exec.tradeTicket = 0;
            }
          } else {
            exec.profitProtectPhase = 'COMPLETE';
            exec.tradeTicket = 0;
          }
          dirty = true;
          this.logger.log(
            fullCloseFromPeak
              ? `TG profit protect full close ${symbol} ${direction} retrace ${settings.fullCloseRetracePct}% · peak ${peak}`
              : partialBook
                ? `TG profit book partial ${symbol} ${direction} ${bookVolumePct}% · peak ${peak} · open ${stillOpen.volume} lots`
                : `TG profit book ${symbol} ${direction} peak ${exec.reEntryPivotPrice} · cycle ${exec.profitProtectCycles}`,
          );
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          this.logger.warn(`TG profit book close failed: ${msg.slice(0, 120)}`);
        }
      }

      if (dirty) {
        row.tradeExecutions = executions;
        await row.save();
      }
    }
  }

  /**
   * SL trail (sl-trail.ts) of a Fusion trade: at TP1 half is closed (when the lot can be split) and the SL of the rest moves
   * to the entry; the last target stays at the broker. A part the broker refused is tried again on the next pass.
   * Returns true when `exec` changed.
   */
  private async followSlTrail(input: {
    ownerId: string;
    accountId: string;
    symbol: string;
    direction: 'BUY' | 'SELL';
    mark: number;
    exec: TelegramSignalTradeExecution;
    pos: Pick<MetaRpcPositionInfo, 'priceOpen' | 'volume'> & { stopLoss?: number; takeProfit?: number };
    targets: Array<{ target: number; price: number }>;
    rowId: string;
  }): Promise<boolean> {
    const { ownerId, accountId, symbol, direction, mark, exec, pos } = input;
    const ticket = exec.tradeTicket;
    const entry = pos.priceOpen;
    const targets = [...input.targets].sort((a, b) => a.target - b.target);
    if (!targets.length || !(entry > 0)) return false;
    let changed = false;
    if (!(exec.initialOpenVolume && exec.initialOpenVolume > 0)) {
      exec.initialOpenVolume = pos.volume;
      changed = true;
    }
    const notify = (note: { title: string; body: string; voiceSpeech?: string }, key: string) => this.pushNotify.notifyOwner(ownerId, {
      ...note, kind: 'success', source: 'fusion-agent', href: '/fusion-agent', dedupKey: `fusion:sltrail:${input.rowId}:${ticket}:${key}`,
    });

    const waiting = exec.slTrailTriedAt !== undefined && Date.now() - new Date(exec.slTrailTriedAt).getTime() < SL_TRAIL_RETRY_MS;
    if (!exec.ladderTp1ClosedAt && !waiting) {
      const step = slTrailStep(symbol, entry, targets[0].price, targets[targets.length - 1].price);
      if (!exec.slTrailTries && !slTrailReached(direction, mark, step)) return changed;
      // Smaller than at the start: half was closed by an order whose answer was lost, or the user closed a part.
      const half = pos.volume < exec.initialOpenVolume! - 0.0005 ? 0 : partialCloseVolume(pos.volume, 50);
      let failed = false;
      if (half > 0) {
        try {
          await this.brokers.closePosition(ownerId, accountId, { ticket, volume: half, slippage: 30 });
        } catch (error) {
          failed = true;
          exec.slTrailTries = (exec.slTrailTries ?? 0) + 1;
          exec.slTrailTriedAt = new Date();
          const msg = error instanceof Error ? error.message : String(error);
          this.logger.warn(`Fusion SL trail half close failed ticket ${ticket}: ${msg.slice(0, 120)}`);
        }
      }
      changed = true;
      if (!failed || exec.slTrailTries! >= SL_TRAIL_TRIES) {
        exec.ladderTp1ClosedAt = new Date();
        exec.tp1NotifiedAt = exec.ladderTp1ClosedAt;
        notify(formatTgSlTrailNotification({ symbol, step, entry, lotsClosed: half, failed }), 'tp1');
      }
    }

    const dir = direction === 'BUY' ? 1 : -1;
    if (exec.slTrailStopAt || (pos.stopLoss && pos.stopLoss > 0 && (pos.stopLoss - entry) * dir >= -1e-9)) return changed;
    try {
      if ((mark - entry) * dir <= 0) {
        // Back at the entry before the SL could be moved.
        await this.brokers.closePosition(ownerId, accountId, { ticket, volume: 0, slippage: 30 });
        exec.positionExitNotifiedAt = new Date();
        exec.lastExitKind = 'BREAKEVEN';
        exec.profitProtectPhase = 'COMPLETE';
        notify({ title: `${symbol} ${direction} closed at the entry`, body: `After TP1 the price came back to the entry ${entry}.` }, 'entry');
        this.logger.log(`Fusion SL trail ${symbol} ${direction} ticket ${ticket} closed at the entry ${entry}`);
      } else {
        await this.brokers.modifyOrder(ownerId, accountId, {
          ticket, stopLoss: entry, ...(pos.takeProfit && pos.takeProfit > 0 ? { takeProfit: pos.takeProfit } : {}),
        });
        exec.currentStopLoss = entry;
        this.logger.log(`Fusion SL trail ${symbol} ${direction} ticket ${ticket} SL to entry ${entry}`);
      }
      exec.slTrailStopAt = new Date();
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Fusion SL trail SL to entry failed ticket ${ticket}: ${msg.slice(0, 120)}`);
      return changed;
    }
  }

  /**
   * Re-entry trade: 0.01 lot closes in full, more books half and the rest runs on. After a full close the cycle
   * goes on: the next re-entry waits for the price to pass this peak again (or the usual rule below X).
   */
  private async lossGuardReentryBook(input: {
    ownerId: string;
    accountId: string;
    symbol: string;
    direction: 'BUY' | 'SELL';
    mark: number;
    exec: TelegramSignalTradeExecution;
    openVolume: number;
    retracePct: number;
    rowId: string;
    fusion: boolean;
  }): Promise<void> {
    const { ownerId, accountId, symbol, direction, mark, exec } = input;
    const entry = exec.entryPrice ?? 0;
    const peak = peakFavorableFromMark(direction, exec.maxFavorablePrice ?? entry, mark);
    exec.maxFavorablePrice = peak;
    const book = lossGuardReentryShouldBook({
      side: direction,
      symbol,
      entryPrice: entry,
      peak,
      mark,
      retracePct: input.retracePct,
      bookedPeak: exec.profitProtectPeakBooked,
    });
    if (!book) return;
    const closeVol = lossGuardReentryBookVolume(input.openVolume, 50);
    const ticket = exec.tradeTicket;
    try {
      await this.brokers.closePosition(ownerId, accountId, { ticket, volume: closeVol, slippage: 30 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Loss-guard re-entry book failed #${ticket}: ${msg.slice(0, 120)}`);
      return;
    }
    exec.profitProtectLastBookVolume = closeVol > 0 ? closeVol : input.openVolume;
    if (closeVol > 0) {
      exec.profitProtectPeakBooked = peak;
      exec.maxFavorablePrice = mark;
      this.notifyLossGuard(ownerId, input.fusion, {
        title: `Profit protect · ${symbol} ${direction} half booked`,
        body: `Re-entry booked ${closeVol} lots at ${mark} (peak ${peak}). The rest keeps running.`,
        kind: 'success',
        dedupKey: `lg:book:${input.rowId}:${accountId}:${ticket}:${peak}`,
      });
      return;
    }
    exec.profitProtectPhase = 'WATCH_LOSS_REENTRY';
    exec.tradeTicket = 0;
    exec.lossGuardExitedAt = new Date();
    exec.lossGuardBackSince = undefined;
    exec.lossGuardReentryLevel = peak;
    exec.lossGuardWorstSinceExit = undefined;
    exec.lossGuardAi = false;
    exec.positionExitNotifiedAt = new Date();
    exec.lastExitKind = 'PROFIT_BOOK_FULL';
    this.notifyLossGuard(ownerId, input.fusion, {
      title: `Profit protect · ${symbol} ${direction} closed in profit`,
      body: `Re-entry closed at ${mark} (peak ${peak}). Next re-entry when the price passes ${peak} again.`,
      kind: 'success',
      dedupKey: `lg:bookfull:${input.rowId}:${accountId}:${ticket}`,
    });
    this.logger.log(`Loss-guard re-entry booked ${symbol} ${direction} ticket ${ticket} at ${mark} (peak ${peak}) acct ${accountId.slice(-6)}`);
  }

  /**
   * Loss guard, position open: fix the exit level on first sight, then close the whole position when the
   * price reaches it while the broker stop is still wider. Returns true when the position was closed.
   */
  private async lossGuardMaybeExit(input: {
    ownerId: string;
    accountId: string;
    symbol: string;
    direction: 'BUY' | 'SELL';
    mark: number;
    exec: TelegramSignalTradeExecution;
    pos: Pick<MetaRpcPositionInfo, 'symbol' | 'priceOpen' | 'volume'> & { stopLoss?: number };
    signalSl: number;
    finalTp?: number;
    settings: LossGuardSettings;
    rowId: string;
    fusion: boolean;
  }): Promise<boolean> {
    const { ownerId, accountId, symbol, direction, mark, exec, pos } = input;
    if (!(exec.lossGuardExitPrice && exec.lossGuardExitPrice > 0)) {
      const guardSymbol = pos.symbol || symbol;
      const value = input.settings.bufferMode === 'usd'
        ? await this.brokers.symbolMoneyValue(ownerId, accountId, guardSymbol)
        : null;
      const levels = lossGuardLevels({
        side: direction,
        symbol: guardSymbol,
        entryPrice: exec.entryPrice && exec.entryPrice > 0 ? exec.entryPrice : pos.priceOpen,
        stopLoss: pos.stopLoss && pos.stopLoss > 0 ? pos.stopLoss : input.signalSl,
        distance: lossGuardDistance(input.settings, guardSymbol, value),
        value,
      });
      if (!levels) return false;
      exec.lossGuardExitPrice = levels.exitPrice;
      exec.lossGuardStopLoss = levels.stopLoss;
      exec.lossGuardTakeProfit = input.finalTp && input.finalTp > 0 ? input.finalTp : undefined;
      exec.lossGuardVolume = exec.initialOpenVolume && exec.initialOpenVolume > 0 ? exec.initialOpenVolume : pos.volume;
    }
    const exitPrice = exec.lossGuardExitPrice;
    if (!lossGuardStopStillWide(direction, pos.stopLoss, exitPrice)) return false;
    if (!lossGuardShouldExit(direction, mark, exitPrice)) return false;

    try {
      await this.brokers.closePosition(ownerId, accountId, { ticket: exec.tradeTicket, volume: 0, slippage: 30 });
    } catch (error) {
      // Closing again next tick is safe (a closed ticket cannot close twice).
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Loss guard close failed #${exec.tradeTicket}: ${msg.slice(0, 120)}`);
      return false;
    }
    const closedTicket = exec.tradeTicket;
    exec.profitProtectPhase = 'WATCH_LOSS_REENTRY';
    exec.tradeTicket = 0;
    exec.lossGuardExitedAt = new Date();
    exec.lossGuardBackSince = undefined;
    exec.positionExitNotifiedAt = new Date();
    exec.lastExitKind = 'LOSS_GUARD';
    this.notifyLossGuard(ownerId, input.fusion, {
      title: `Loss guard · ${symbol} ${direction} closed`,
      body: `Price reached ${exitPrice} before the SL ${exec.lossGuardStopLoss}. Re-entry when it is back past ${exitPrice}.`,
      kind: 'warn',
      dedupKey: `lg:exit:${input.rowId}:${accountId}:${closedTicket}`,
    });
    this.logger.log(`Loss guard exit ${symbol} ${direction} ticket ${closedTicket} at ${mark} (level ${exitPrice}) acct ${accountId.slice(-6)}`);
    return true;
  }

  /** Loss guard, flat after an exit: end on SL/TP touch, wait, or re-enter with the original lot, SL and TP. */
  private async lossGuardWait(input: {
    ownerId: string;
    accountId: string;
    symbol: string;
    direction: 'BUY' | 'SELL';
    mark: number;
    exec: TelegramSignalTradeExecution;
    takeProfit?: number;
    settings?: LossGuardSettings;
    rowId: string;
    messageId: number;
    fusion: boolean;
  }): Promise<void> {
    const { ownerId, accountId, symbol, direction, mark, exec } = input;
    const end = (reason: string) => {
      exec.profitProtectPhase = 'COMPLETE';
      exec.lossGuardDone = true;
      exec.lossGuardBackSince = undefined;
      this.logger.log(`Loss guard ended ${symbol} ${direction} (${reason}) acct ${accountId.slice(-6)}`);
    };
    if (!input.settings?.enabled || !exec.lossGuardExitPrice || !exec.lossGuardStopLoss || !exec.lossGuardExitedAt) {
      end('disabled');
      return;
    }
    const state = {
      side: direction,
      symbol,
      exitPrice: exec.lossGuardExitPrice,
      stopLoss: exec.lossGuardStopLoss,
      takeProfit: exec.lossGuardTakeProfit,
      exitedAt: exec.lossGuardExitedAt,
      backSince: exec.lossGuardBackSince,
      reentryLevel: exec.lossGuardReentryLevel,
      worstSinceExit: exec.lossGuardWorstSinceExit,
    };
    const aiScore = this.directions && lossGuardWantsAiScore(state, mark, input.settings)
      ? await this.directions.latestScore(ownerId, symbol)
      : null;
    const decision = lossGuardWaitDecision(state, mark, input.settings, new Date(), aiScore);
    if (decision.action === 'complete') {
      end(decision.reason);
      this.notifyLossGuard(ownerId, input.fusion, {
        title: `Loss guard · ${symbol} finished`,
        body: decision.reason === 'stop_touched'
          ? `Price touched the original SL ${exec.lossGuardStopLoss}. No more re-entries.`
          : 'Price reached the target while flat. No more re-entries.',
        kind: 'info',
        dedupKey: `lg:end:${input.rowId}:${accountId}:${exec.lossGuardCycles ?? 0}`,
      });
      return;
    }
    if (decision.action === 'wait') {
      exec.lossGuardBackSince = decision.backSince ?? undefined;
      exec.lossGuardReentryLevel = decision.reentryLevel ?? undefined;
      exec.lossGuardWorstSinceExit = decision.worstSinceExit ?? undefined;
      return;
    }

    const volume = exec.lossGuardVolume && exec.lossGuardVolume > 0 ? exec.lossGuardVolume : 0.01;
    // AI re-entry: its own SL (aiReentrySlPoints away). Otherwise the original SL.
    const backPast = exec.lossGuardReentryLevel ?? exec.lossGuardExitPrice;
    try {
      await this.brokers.reconcileSession(ownerId, accountId);
      const placed = await placeReentryOrder(this.brokers, ownerId, accountId, {
        symbol: await this.brokers.resolveBrokerSymbol(ownerId, accountId, symbol),
        side: direction,
        volume,
        stop: decision.ai ? { points: input.settings.aiReentrySlPoints } : { price: exec.lossGuardStopLoss },
        takeProfit: input.takeProfit,
        comment: `TG-lg${input.messageId}`,
      });
      if (placed.status === 'blocked') {
        this.notifyReentryBlocked(ownerId, input.fusion, symbol, placed.reason, `${input.rowId}:${accountId}`);
        return;
      }
      const { ticket, entryPrice, stopLoss: reStopLoss } = placed;
      const stopProblem = reentryStopProblem(placed.stop);
      if (stopProblem) {
        exec.tradeTicket = placed.stop.status === 'closed' ? 0 : ticket;
        exec.lossGuardLastError = stopProblem;
        end('re-entry without SL');
        this.notifyReentryStopProblem(ownerId, input.fusion, symbol, stopProblem, ticket);
        return;
      }
      exec.tradeTicket = ticket;
      exec.tradePending = false;
      exec.entryPrice = entryPrice;
      exec.currentStopLoss = reStopLoss;
      exec.lossGuardAi = decision.ai;
      exec.lossGuardReentryLevel = undefined;
      exec.lossGuardWorstSinceExit = undefined;
      exec.maxFavorablePrice = entryPrice;
      exec.profitProtectPeakBooked = undefined;
      exec.profitProtectPhase = 'ACTIVE';
      exec.positionExitNotifiedAt = undefined;
      exec.lastExitKind = undefined;
      exec.tradeActiveNotifiedAt = new Date();
      exec.lossGuardBackSince = undefined;
      exec.lossGuardCycles = (exec.lossGuardCycles ?? 0) + 1;
      this.notifyLossGuard(ownerId, input.fusion, {
        title: `Loss guard · ${symbol} ${direction} ${decision.ai ? 'AI ' : ''}re-entry`,
        body: decision.ai
          ? `Fusion direction ${decision.score > 0 ? '+' : ''}${decision.score}: ${volume} lots at ${entryPrice}, SL ${reStopLoss}. Re-entry #${exec.lossGuardCycles}.`
          : `Back past ${backPast}: ${volume} lots, SL ${reStopLoss}. Re-entry #${exec.lossGuardCycles}.`,
        kind: 'success',
        dedupKey: `lg:re:${input.rowId}:${accountId}:${ticket}`,
      });
      this.logger.log(`Loss guard re-entry ${symbol} ${direction} ticket ${ticket} #${exec.lossGuardCycles} entry ${entryPrice} SL ${reStopLoss} (${placed.stop.status}) acct ${accountId.slice(-6)}`);
    } catch (error) {
      // The order may or may not exist at the broker: never retry blindly. Stop the guard and tell the owner.
      const msg = error instanceof Error ? error.message : String(error);
      exec.lossGuardLastError = msg.slice(0, 200);
      end('re-entry failed');
      this.logger.warn(`Loss guard re-entry failed ${symbol} acct ${accountId.slice(-6)}: ${msg.slice(0, 120)}`);
      this.notifyLossGuard(ownerId, input.fusion, {
        title: `Loss guard · ${symbol} re-entry failed`,
        body: 'The re-entry order could not be confirmed, so the loss guard stopped for this trade. Check your MT5 positions.',
        kind: 'warn',
        dedupKey: `lg:fail:${input.rowId}:${accountId}:${exec.lossGuardCycles ?? 0}`,
      });
    }
  }

  /** One message per trade and account: the check runs every second while the re-entry waits. */
  private notifyReentryBlocked(ownerId: string, fusion: boolean, symbol: string, reason: string, key: string): void {
    this.notifyLossGuard(ownerId, fusion, {
      title: `${symbol} re-entry waiting`,
      body: reason,
      kind: 'warn',
      dedupKey: `re:blocked:${key}`,
    });
  }

  private notifyReentryStopProblem(ownerId: string, fusion: boolean, symbol: string, body: string, key: string | number): void {
    this.logger.warn(`Re-entry ${symbol} ${key}: ${body}`);
    this.notifyLossGuard(ownerId, fusion, { title: `${symbol} re-entry problem`, body, kind: 'warn', dedupKey: `re:stop:${key}` });
  }

  private notifyLossGuard(
    ownerId: string,
    fusion: boolean,
    note: { title: string; body: string; kind: 'success' | 'warn' | 'info'; dedupKey: string },
  ): void {
    this.pushNotify.notifyOwner(ownerId, {
      ...note,
      source: fusion ? 'fusion-agent' : 'telegram-signal',
      href: fusion ? '/fusion-agent' : '/telegram-group-signals',
    });
  }
}