import { processHasRole } from '../modules/platform/process-roles';
import { brokerSymbolMatches } from '../brokers/broker-symbol.util';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { TelegramIngestedSignal } from './schemas/telegram-ingested-signal.schema';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { computeTgEntryStepTrailStop } from './telegram-trail-sl.util';
import { peakFavorableFromMark } from '../strategies/half-profit-trail.util';
import { PushNotificationService } from '../notifications/push-notification.service';
import { roundPrice } from '../auto-trade/auto-trade-risk.util';
import { formatTgTrailSlPushNotification } from './telegram-trail-sl-notify.util';
import {
  formatTgManualCloseNotification,
  formatTgOrderPlacedNotification,
  formatTgSlHitNotification,
  formatTgTargetCompleteNotification,
} from './telegram-tg-lifecycle-notify.util';
import { classifyTgPositionExit, targetLevelHit, type TgExitKind } from './tg-exit-classify.util';
import { resolveTelegramAutoTradeTargets } from './telegram-auto-trade-targets.util';
import { tgEligibleForRunnerTrail } from './telegram-profit-protect.util';

@Injectable()
export class TelegramTrailSlMonitor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramTrailSlMonitor.name);
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(
    private readonly brokers: BrokerAccountService,
    private readonly pushNotify: PushNotificationService,
    @InjectModel(TelegramIngestedSignal.name)
    private readonly signals: Model<TelegramIngestedSignal>,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
  ) {}

  onModuleInit() {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('position-worker')) return;
    this.timer = setInterval(() => void this.tick(), 20_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const owners = await this.links
        .find({ autoTradeEnabled: true })
        .select(
          'ownerId autoTradeTrailSlEnabled autoTradeTrailStartPoints autoTradeTrailSlUpsidePoints autoTradeTrailSlDownsidePoints',
        )
        .lean()
        .exec();
      for (const link of owners) {
        const ownerId = String(link.ownerId);
        await this.lifecycleForOwner(ownerId);
        await this.trailForOwner(ownerId, link);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`TG trail tick failed: ${msg.slice(0, 160)}`);
    } finally {
      this.ticking = false;
    }
  }

  private async lifecycleForOwner(ownerId: string): Promise<void> {
    const rows = await this.signals
      .find({
        ownerId: new Types.ObjectId(ownerId),
        status: { $in: ['NOTIFIED', 'RECEIVED'] },
        tradeExecutions: { $exists: true, $not: { $size: 0 } },
      })
      .limit(40)
      .exec();

    for (const row of rows) {
      const symbol = row.payload?.symbol;
      const direction = row.payload?.direction;
      if (!symbol || (direction !== 'BUY' && direction !== 'SELL')) continue;

      let executions = row.tradeExecutions ?? [];
      let dirty = false;

      for (let i = 0; i < executions.length; i += 1) {
        const exec = executions[i];
        if (!(exec.tradeTicket > 0)) continue;
        const accountId = String(exec.accountId);

        let snap: Awaited<ReturnType<BrokerAccountService['listOpenPositions']>> | undefined;
        try {
          snap = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
        } catch {
          continue;
        }
        let pos = snap.positions.find((p) => p.ticket === exec.tradeTicket);

        if (exec.tradePending) {
          let stillPending = false;
          try {
            const pendingSnap = await this.brokers.listPendingOrders(ownerId, accountId);
            stillPending = pendingSnap.orders.some((o) => o.ticket === exec.tradeTicket);
          } catch {
            /* retry next tick */
          }
          if (stillPending) {
            continue;
          }
          const tgComment = `TG-${row.messageId}`;
          const symbolConfig = await this.brokers.symbolConfig(ownerId, accountId);
          const filled = snap.positions.find(
            (p) =>
              brokerSymbolMatches(p.symbol, symbol, symbolConfig)
              && p.side === direction
              && (p.comment === tgComment || p.ticket === exec.tradeTicket),
          );
          if (filled) {
            exec.tradePending = false;
            exec.tradeTicket = filled.ticket;
            exec.entryPrice = filled.priceOpen;
            exec.currentStopLoss = filled.stopLoss ?? exec.currentStopLoss ?? row.payload.stopLoss ?? undefined;
            exec.maxFavorablePrice = filled.priceOpen;
            exec.tradeActiveNotifiedAt = exec.tradeActiveNotifiedAt ?? new Date();
            dirty = true;
            pos = filled;
            const note = formatTgOrderPlacedNotification({
              symbol,
              direction,
              ticket: filled.ticket,
              pending: false,
              volume: filled.volume,
            });
            this.pushNotify.notifyOwner(ownerId, {
              title: note.title,
              body: note.body,
              kind: 'success',
              source: 'telegram-signal',
              href: '/telegram-group-signals',
              dedupKey: `tg:place:${String(row._id)}:${filled.ticket}:filled`,
              voiceSpeech: note.voiceSpeech,
            });
          }
        }

        let quoteBid = 0;
        let quoteAsk = 0;
        try {
          const quote = await this.brokers.symbolQuote(ownerId, accountId, await this.brokers.resolveBrokerSymbol(ownerId, accountId, symbol));
          quoteBid = quote.bid;
          quoteAsk = quote.ask;
        } catch {
          /* optional for TP touch */
        }
        const mark = direction === 'BUY' ? quoteBid : quoteAsk;

        if (pos) {
          if (!exec.tradeActiveNotifiedAt) {
            const entry = pos.priceOpen > 0 ? pos.priceOpen : exec.entryPrice;
            if (entry !== undefined && entry > 0) {
              const wasPending = exec.tradePending;
              exec.tradePending = false;
              exec.entryPrice = entry;
              exec.currentStopLoss = pos.stopLoss ?? exec.currentStopLoss ?? row.payload.stopLoss ?? undefined;
              exec.maxFavorablePrice = entry;
              exec.tradeActiveNotifiedAt = new Date();
              dirty = true;
              if (wasPending) {
                const note = formatTgOrderPlacedNotification({
                  symbol,
                  direction,
                  ticket: exec.tradeTicket,
                  pending: false,
                  volume: pos.volume,
                });
                this.pushNotify.notifyOwner(ownerId, {
                  title: note.title,
                  body: note.body,
                  kind: 'success',
                  source: 'telegram-signal',
                  href: '/telegram-group-signals',
                  dedupKey: `tg:place:${String(row._id)}:${exec.tradeTicket}:filled`,
                  voiceSpeech: note.voiceSpeech,
                });
              }
            }
          }

          const targets = exec.smartTakeProfit
            ? [{ target: 3, price: exec.smartTakeProfit }]
            : row.payload?.targets ?? [];
          for (const t of targets) {
            if (t.target !== 1 && t.target !== 2 && t.target !== 3) continue;
            if (t.target === 1 && (exec.tp1NotifiedAt || exec.ladderTp1ClosedAt)) continue;
            if (t.target === 2 && (exec.tp2NotifiedAt || exec.ladderTp2ClosedAt)) continue;
            if (t.target === 3 && exec.tp3NotifiedAt) continue;
            if (!(mark > 0) || !targetLevelHit(direction, mark, t.price)) continue;
            if (t.target === 1) exec.tp1NotifiedAt = new Date();
            if (t.target === 2) exec.tp2NotifiedAt = new Date();
            if (t.target === 3) exec.tp3NotifiedAt = new Date();
            dirty = true;
            const note = formatTgTargetCompleteNotification({
              symbol,
              targetNum: t.target as 1 | 2 | 3,
              targetPrice: t.price,
            });
            this.pushNotify.notifyOwner(ownerId, {
              title: note.title,
              body: note.body,
              kind: 'success',
              source: 'telegram-signal',
              href: '/telegram-group-signals',
              dedupKey: `tg:tp${t.target}:${String(row._id)}:${exec.tradeTicket}:${t.price}`,
              voiceSpeech: note.voiceSpeech,
            });
          }
        }

        const wasLive =
          Boolean(exec.tradeActiveNotifiedAt) ||
          (!exec.tradePending && exec.entryPrice !== undefined && exec.entryPrice > 0);
        if (
          !pos &&
          wasLive &&
          !exec.positionExitNotifiedAt &&
          exec.lastExitKind !== 'PROFIT_BOOK' &&
          exec.lastExitKind !== 'LOSS_GUARD' &&
          exec.profitProtectPhase !== 'WATCH_REENTRY' &&
          exec.profitProtectPhase !== 'WATCH_LOSS_REENTRY'
        ) {
          exec.positionExitNotifiedAt = new Date();
          dirty = true;

          const closed = await this.brokers.findClosedHistoryTicket(ownerId, accountId, exec.tradeTicket);
          const closePrice = closed?.price ?? mark ?? exec.entryPrice ?? 0;
          const sl = exec.currentStopLoss ?? row.payload.stopLoss;
          if (sl == null || sl <= 0) continue;
          const targets = exec.smartTakeProfit
            ? [{ target: 3, price: exec.smartTakeProfit }]
            : row.payload?.targets ?? [];
          let exitKind: TgExitKind = classifyTgPositionExit({
            symbol,
            side: direction,
            closePrice,
            stopLoss: sl,
            targets,
          });

          const tpAlreadyNotified =
            (exitKind === 'TP1' && Boolean(exec.tp1NotifiedAt)) ||
            (exitKind === 'TP2' && Boolean(exec.tp2NotifiedAt)) ||
            (exitKind === 'TP3' && Boolean(exec.tp3NotifiedAt));

          if (!tpAlreadyNotified && exitKind.startsWith('TP')) {
            const n = Number(exitKind.slice(2));
            const t = targets.find((row) => row.target === n);
            if (t && n >= 1 && n <= 3) {
              if (n === 1) exec.tp1NotifiedAt = exec.tp1NotifiedAt ?? new Date();
              if (n === 2) exec.tp2NotifiedAt = exec.tp2NotifiedAt ?? new Date();
              if (n === 3) exec.tp3NotifiedAt = exec.tp3NotifiedAt ?? new Date();
              const note = formatTgTargetCompleteNotification({
                symbol,
                targetNum: n as 1 | 2 | 3,
                targetPrice: t.price,
              });
              this.pushNotify.notifyOwner(ownerId, {
                title: note.title,
                body: note.body,
                kind: 'success',
                source: 'telegram-signal',
                href: '/telegram-group-signals',
                dedupKey: `tg:tp${n}:close:${String(row._id)}:${exec.tradeTicket}`,
                voiceSpeech: note.voiceSpeech,
              });
            }
          } else if (!tpAlreadyNotified && exitKind === 'SL') {
            const note = formatTgSlHitNotification({ symbol, slPrice: sl });
            this.pushNotify.notifyOwner(ownerId, {
              title: note.title,
              body: note.body,
              kind: 'warn',
              source: 'telegram-signal',
              href: '/telegram-group-signals',
              dedupKey: `tg:slhit:${String(row._id)}:${exec.tradeTicket}`,
              voiceSpeech: note.voiceSpeech,
            });
          } else if (!tpAlreadyNotified && exitKind === 'MANUAL') {
            const accountName = await this.brokers.resolveAccountLabel(ownerId, accountId);
            const note = formatTgManualCloseNotification(accountName);
            this.pushNotify.notifyOwner(ownerId, {
              title: note.title,
              body: note.body,
              kind: 'info',
              source: 'telegram-signal',
              href: '/telegram-group-signals',
              dedupKey: `tg:manual:${String(row._id)}:${exec.tradeTicket}`,
              voiceSpeech: note.voiceSpeech,
            });
          }
          exec.lastExitKind = exitKind;
        }
      }

      if (dirty) {
        row.tradeExecutions = executions;
        await row.save();
      }
    }
  }

  private async trailForOwner(
    ownerId: string,
    link: {
      autoTradeTrailSlEnabled?: boolean;
      autoTradeTrailStartPoints?: number;
      autoTradeTrailSlUpsidePoints?: number;
      autoTradeTrailSlDownsidePoints?: number;
    },
  ): Promise<void> {
    const startPts = Math.max(0.01, link.autoTradeTrailStartPoints ?? 20);
    const upside = Math.max(0.01, link.autoTradeTrailSlUpsidePoints ?? 5);
    const downside = Math.max(0.01, link.autoTradeTrailSlDownsidePoints ?? 5);

    const fullLink = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).lean().exec();
    const ppTargets = fullLink ? resolveTelegramAutoTradeTargets(fullLink as TelegramUserLink) : [];

    const rows = await this.signals
      .find({
        ownerId: new Types.ObjectId(ownerId),
        status: { $in: ['NOTIFIED', 'RECEIVED'] },
        tradeExecutions: { $exists: true, $not: { $size: 0 } },
      })
      .limit(40)
      .exec();

    for (const row of rows) {
      const symbol = row.payload?.symbol;
      const direction = row.payload?.direction;
      if (!symbol || (direction !== 'BUY' && direction !== 'SELL')) continue;

      let executions = row.tradeExecutions ?? [];
      let dirty = false;

      for (let i = 0; i < executions.length; i += 1) {
        const exec = executions[i];
        if (exec.tradePending || !(exec.tradeTicket > 0)) continue;

        const accountId = String(exec.accountId);
        const ppOn = Boolean(
          ppTargets.find((t) => t.accountId === accountId)?.profitProtect?.enabled,
        );
        const trailFromEntry = Boolean(link.autoTradeTrailSlEnabled);
        if (ppOn) {
          if (!tgEligibleForRunnerTrail(exec)) continue;
        } else if (!trailFromEntry) {
          continue;
        }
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

        let entry = exec.entryPrice;
        let currentSl = exec.currentStopLoss ?? row.payload.stopLoss;
        if (entry === undefined || entry <= 0) {
          const snap = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
          const pos = snap.positions.find((p) => p.ticket === exec.tradeTicket);
          if (!pos) continue;
          entry = pos.priceOpen;
          currentSl = pos.stopLoss ?? currentSl;
          exec.entryPrice = entry;
          exec.currentStopLoss = currentSl ?? undefined;
          exec.maxFavorablePrice = entry;
          dirty = true;
        } else {
          const snap = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
          const pos = snap.positions.find((p) => p.ticket === exec.tradeTicket);
          if (!pos) continue;
          if (pos.stopLoss && pos.stopLoss > 0) currentSl = pos.stopLoss;
        }

        if (entry === undefined || !(entry > 0) || currentSl == null || currentSl <= 0) continue;

        const stepPts = direction === 'BUY' ? upside : downside;
        const peak = peakFavorableFromMark(
          direction,
          exec.maxFavorablePrice ?? entry,
          mark,
        );
        if (peak !== exec.maxFavorablePrice) {
          exec.maxFavorablePrice = peak;
          dirty = true;
        }
        const update = computeTgEntryStepTrailStop({
          side: direction,
          entryPrice: entry,
          markPrice: mark,
          currentStopLoss: currentSl,
          trailStartPoints: startPts,
          trailStepPoints: stepPts,
          maxFavorablePrice: exec.maxFavorablePrice,
          symbol,
        });
        if (!update) continue;

        exec.trailStepsApplied = update.trailStepsApplied;
        dirty = true;

        const prevSl = roundPrice(symbol, currentSl);
        const nextSl = roundPrice(symbol, update.stopLoss);
        try {
          await this.brokers.modifyOrder(ownerId, accountId, {
            ticket: exec.tradeTicket,
            stopLoss: update.stopLoss,
          });
          exec.currentStopLoss = update.stopLoss;
          exec.trailSlPrevPrice = prevSl;
          exec.trailSlLastPrice = nextSl;
          exec.trailSlLastNotifiedAt = new Date();
          dirty = true;
          this.logger.log(
            `TG trail SL ${symbol} ${direction} ticket ${exec.tradeTicket} → ${nextSl} (${update.trailStepsApplied}×${stepPts} from entry)`,
          );
          const note = formatTgTrailSlPushNotification({
            symbol,
            direction,
            nextSl,
            prevSl,
            stepPoints: stepPts,
            ticket: exec.tradeTicket,
          });
          this.pushNotify.notifyOwner(ownerId, {
            title: note.title,
            body: note.body,
            kind: 'success',
            source: 'telegram-signal',
            href: '/telegram-group-signals',
            dedupKey: `tg:trail:${String(row._id)}:${exec.tradeTicket}:${nextSl}`,
            voiceSpeech: note.voiceSpeech,
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          this.logger.warn(`TG trail modify failed ticket ${exec.tradeTicket}: ${msg.slice(0, 120)}`);
        }
      }

      if (dirty) {
        row.tradeExecutions = executions;
        await row.save();
      }
    }
  }
}