import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccount } from './broker-account.schema';
import { ManualProtectWatch, ManualProtectWatchDocument } from './schemas/manual-protect-watch.schema';
import { BrokerAccountService } from './broker-account.service';
import { isManualTradeOrderComment } from '../auto-trade/auto-trade-order.constants';
import {
  normalizeProfitProtectSettings,
  protectionActive,
  profitProtectRetracePct,
  resolveTgBookRetracePct,
  resolveTgReEntryVolume,
  shouldTgBookProfit,
  shouldTgFullCloseFromPeak,
  tgOppositeMove,
  tgReEntryReady,
  updateExecPeak,
} from '../telegram-group-signals/telegram-profit-protect.util';
import type { TelegramAccountProfitProtectSettings } from '../telegram-group-signals/telegram-profit-protect.types';
import type { TelegramSignalTradeExecution } from '../telegram-group-signals/schemas/telegram-ingested-signal.schema';
import { partialCloseVolume } from '../auto-trade/profit-protect.util';
import { reentrySlPointsFor } from '../auto-trade/reentry-sl-by-symbol.util';
import { MetaRpcUnknownOutcomeError } from './metarpc.types';
import { placeReentryOrder, reentryStopProblem, type ReentryResult } from './reentry-stop.util';
import { targetLevelHit } from '../telegram-group-signals/tg-exit-classify.util';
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
import { peakFavorableFromMark } from '../strategies/half-profit-trail.util';
import { PushNotificationService } from '../notifications/push-notification.service';
import { FusionDirectionService } from '../fusion-agent/direction/fusion-direction.service';

const LOSS_GUARD_COMMENT = 'TradeAIPro-Manual-LG';

@Injectable()
export class ManualProfitProtectMonitor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ManualProfitProtectMonitor.name);
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(
    private readonly brokers: BrokerAccountService,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    @InjectModel(ManualProtectWatch.name) private readonly watches: Model<ManualProtectWatch>,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Resolved lazily so the brokers module does not have to import notifications. */
  private notify(ownerId: string, note: { title: string; body: string; kind: 'success' | 'warn' | 'info'; dedupKey: string }) {
    try {
      const push = this.moduleRef.get(PushNotificationService, { strict: false });
      push.notifyOwner(ownerId, { ...note, source: 'broker', href: '/positions' });
    } catch {
      // Notifications are optional here.
    }
  }

  /** One message per trade: the check runs every second while the re-entry waits. */
  private notifyReentryBlocked(ownerId: string, accountId: string, watch: { symbol: string; ticket: number }, reason: string) {
    this.notify(ownerId, {
      title: `${watch.symbol} re-entry waiting`,
      body: reason,
      kind: 'warn',
      dedupKey: `re:manual:blocked:${accountId}:${watch.ticket}`,
    });
  }

  /** True (and the owner is told) when a placed re-entry has no stop loss. */
  private notifyStopProblem(ownerId: string, symbol: string, placed: Extract<ReentryResult, { status: 'placed' }>): boolean {
    const problem = reentryStopProblem(placed.stop);
    if (!problem) return false;
    this.logger.warn(`Manual re-entry ${symbol} #${placed.ticket}: ${problem}`);
    this.notify(ownerId, { title: `${symbol} re-entry problem`, body: problem, kind: 'warn', dedupKey: `re:manual:stop:${placed.ticket}` });
    return true;
  }

  /** Owner's fresh Fusion score for the symbol (AI re-entry), or null. Resolved lazily like notifications. */
  private async fusionScore(ownerId: string, symbol: string): Promise<number | null> {
    try {
      return await this.moduleRef.get(FusionDirectionService, { strict: false }).latestScore(ownerId, symbol);
    } catch {
      return null;
    }
  }

  onModuleInit() {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('position-worker')) return;
    this.timer = setInterval(() => void this.tick(), 1_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private watchToExec(watch: ManualProtectWatchDocument): TelegramSignalTradeExecution {
    return {
      accountId: watch.accountId,
      tradeTicket: watch.ticket,
      tradePending: false,
      entryPrice: watch.entryPrice,
      currentStopLoss: watch.stopLoss,
      maxFavorablePrice: watch.maxFavorablePrice,
      profitProtectPhase: watch.profitProtectPhase,
      profitProtectCycles: watch.profitProtectCycles,
      profitProtectPeakBooked: watch.profitProtectPeakBooked,
      reEntryPivotPrice: watch.reEntryPivotPrice,
      profitProtectLastBookVolume: watch.profitProtectLastBookVolume,
      initialOpenVolume: watch.initialOpenVolume,
    } as TelegramSignalTradeExecution;
  }

  private syncExecToWatch(watch: ManualProtectWatchDocument, exec: TelegramSignalTradeExecution) {
    watch.maxFavorablePrice = exec.maxFavorablePrice;
    watch.profitProtectPhase = exec.profitProtectPhase ?? watch.profitProtectPhase;
    watch.profitProtectPeakBooked = exec.profitProtectPeakBooked;
    watch.profitProtectLastBookVolume = exec.profitProtectLastBookVolume;
    watch.profitProtectCycles = exec.profitProtectCycles ?? watch.profitProtectCycles;
    watch.reEntryPivotPrice = exec.reEntryPivotPrice;
    watch.initialOpenVolume = exec.initialOpenVolume;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const enabledAccounts = await this.accounts
        .find({
          connectionStatus: 'CONNECTED',
          manualProfitProtect: { $exists: true, $ne: null },
          terminalId: { $exists: true, $ne: '' },
        })
        .select('ownerId manualProfitProtect terminalId platform')
        .limit(40)
        .exec();

      for (const account of enabledAccounts) {
        const ownerId = String(account.ownerId);
        const accountId = String(account._id);
        const settings = normalizeProfitProtectSettings(
          account.manualProfitProtect as Partial<TelegramAccountProfitProtectSettings>,
        );
        if (!protectionActive(settings)) continue;

        const snap = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
        const manualOpen = snap.positions.filter((row) => isManualTradeOrderComment(row.comment));
        const openTickets = new Set(manualOpen.map((r) => r.ticket));

        for (const pos of manualOpen) {
          let watch = await this.watches
            .findOne({ ownerId: account.ownerId, accountId: account._id, ticket: pos.ticket })
            .exec();
          if (!watch) {
            watch = await this.watches.create({
              ownerId: account.ownerId,
              accountId: account._id,
              ticket: pos.ticket,
              symbol: pos.symbol,
              side: pos.side,
              entryPrice: pos.priceOpen,
              stopLoss: pos.stopLoss,
              takeProfit: pos.takeProfit,
              profitProtectPhase: 'ACTIVE',
              profitProtectCycles: 0,
              initialOpenVolume: pos.volume,
              maxFavorablePrice: pos.priceOpen,
            });
          }
          if (watch.profitProtectPhase === 'COMPLETE' || watch.profitProtectPhase === 'WATCH_LOSS_REENTRY') continue;
          await this.runWatch(ownerId, accountId, settings, watch, pos.volume, pos.takeProfit, pos.stopLoss);
        }

        // Flat after a loss-guard exit: these rows outlive their closed ticket until they re-enter or end.
        const waiting = await this.watches
          .find({ ownerId: account.ownerId, accountId: account._id, profitProtectPhase: 'WATCH_LOSS_REENTRY' })
          .exec();
        for (const watch of waiting) {
          const lossGuard = settings.lossGuard
            && { ...settings.lossGuard, aiReentrySlPoints: reentrySlPointsFor(settings.reEntrySlBySymbol, watch.symbol, settings.lossGuard.aiReentrySlPoints) };
          await this.runLossGuardWait(ownerId, accountId, lossGuard, watch);
        }

        // Sweep rows whose ticket closed. Keep loss-guard waits, and give a fresh loss-guard re-entry
        // a minute to show up in the broker's position list (it may lag, or open after this tick's snapshot).
        const rowsNow = await this.watches.find({ ownerId: account.ownerId, accountId: account._id }).exec();
        const nowMs = Date.now();
        const doomed = rowsNow
          .filter(
            (row) =>
              !openTickets.has(row.ticket)
              && row.profitProtectPhase !== 'WATCH_LOSS_REENTRY'
              && !(row.lossGuardReenteredAt && nowMs - new Date(row.lossGuardReenteredAt).getTime() < 60_000),
          )
          .map((row) => row._id);
        if (doomed.length > 0) {
          await this.watches.deleteMany({ _id: { $in: doomed } }).exec();
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Manual profit protect tick: ${msg.slice(0, 160)}`);
    } finally {
      this.ticking = false;
    }
  }

  private async runWatch(
    ownerId: string,
    accountId: string,
    settings: TelegramAccountProfitProtectSettings,
    watch: ManualProtectWatchDocument,
    openVolume: number,
    takeProfit?: number,
    liveStopLoss?: number,
  ): Promise<void> {
    const direction = watch.side;
    const symbol = watch.symbol;
    const signalSl = watch.stopLoss && watch.stopLoss > 0 ? watch.stopLoss : watch.entryPrice;

    let quoteBid = 0;
    let quoteAsk = 0;
    try {
      const quote = await this.brokers.symbolQuote(ownerId, accountId, symbol);
      quoteBid = quote.bid;
      quoteAsk = quote.ask;
    } catch {
      return;
    }
    const mark = direction === 'BUY' ? quoteBid : quoteAsk;
    if (!(mark > 0)) return;

  if (settings.untilTpOnly && takeProfit && takeProfit > 0 && targetLevelHit(direction, mark, takeProfit)) {
      watch.profitProtectPhase = 'COMPLETE';
      await watch.save();
      return;
    }

    // An AI re-entry is protected by its own SL: no early exit at X.
    if (settings.lossGuard?.enabled && !watch.lossGuardDone && !watch.lossGuardAi) {
      const exited = await this.lossGuardMaybeExit(ownerId, accountId, settings.lossGuard, watch, {
        mark,
        openVolume,
        takeProfit,
        liveStopLoss,
      });
      if (exited) return;
    }
    // Loss guard on its own: the profit-side steps below stay off.
    if (!settings.enabled) {
      if (watch.isModified()) await watch.save();
      return;
    }
    // A loss-guard re-entry with profit protection on: book on the retrace, no minimum move (loss-guard.util.ts).
    if (settings.lossGuard?.enabled && (watch.lossGuardCycles ?? 0) >= 1) {
      await this.lossGuardReentryBook(ownerId, accountId, settings, watch, mark, openVolume);
      return;
    }

    const exec = this.watchToExec(watch);
    if (!exec.profitProtectPhase) exec.profitProtectPhase = 'ACTIVE';

    if (exec.profitProtectPhase === 'WATCH_REENTRY' && settings.reEntryEnabled) {
      const cycles = exec.profitProtectCycles ?? 0;
      if (settings.maxCycles > 0 && cycles >= settings.maxCycles) {
        watch.profitProtectPhase = 'COMPLETE';
        await watch.save();
        return;
      }
      if (tgOppositeMove(direction, mark, signalSl, settings.oppositeFilter)) {
        watch.profitProtectPhase = 'COMPLETE';
        await watch.save();
        return;
      }
      if (!tgReEntryReady(direction, mark, exec.reEntryPivotPrice)) return;
      try {
        const reVol = resolveTgReEntryVolume(settings, openVolume, exec.profitProtectLastBookVolume);
        const placed = await placeReentryOrder(this.brokers, ownerId, accountId, {
          symbol,
          side: direction,
          volume: reVol,
          stop: { points: reentrySlPointsFor(settings.reEntrySlBySymbol, symbol, settings.reEntrySlPoints) },
          takeProfit,
        });
        if (placed.status === 'blocked') {
          this.notifyReentryBlocked(ownerId, accountId, watch, placed.reason);
          return;
        }
        const { ticket, entryPrice, stopLoss: sl } = placed;
        if (this.notifyStopProblem(ownerId, symbol, placed)) {
          watch.profitProtectPhase = 'COMPLETE';
          await watch.save();
          return;
        }
        await this.watches.deleteOne({ _id: watch._id }).exec();
        await this.watches.create({
          ownerId: watch.ownerId,
          accountId: watch.accountId,
          ticket,
          symbol,
          side: direction,
          entryPrice,
          stopLoss: sl,
          takeProfit,
          profitProtectPhase: 'ACTIVE',
          profitProtectCycles: (exec.profitProtectCycles ?? 0) + 1,
          initialOpenVolume: reVol,
          maxFavorablePrice: entryPrice,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Manual PP re-entry failed: ${msg.slice(0, 100)}`);
        if (error instanceof MetaRpcUnknownOutcomeError) {
          // The order may exist at the broker: sending it again could double the trade.
          watch.profitProtectPhase = 'COMPLETE';
          await watch.save();
        }
      }
      return;
    }

    updateExecPeak(exec, direction, mark);
    if (!exec.initialOpenVolume || exec.initialOpenVolume <= 0) {
      exec.initialOpenVolume = openVolume;
    }
    this.syncExecToWatch(watch, exec);

    const bookVolPct = settings.bookVolumePct ?? 50;

    if (shouldTgFullCloseFromPeak(exec, direction, mark, settings, signalSl, takeProfit)) {
      await this.brokers.closePosition(ownerId, accountId, { ticket: watch.ticket, volume: 0, slippage: 30 });
      watch.profitProtectPhase = 'COMPLETE';
      await watch.save();
      return;
    }

    if (!shouldTgBookProfit(exec, direction, mark, settings, signalSl, takeProfit)) {
      await watch.save();
      return;
    }

    const partialVol = partialCloseVolume(openVolume, bookVolPct);
    const closeVol = partialVol > 0 ? partialVol : 0;
    try {
      await this.brokers.closePosition(ownerId, accountId, {
        ticket: watch.ticket,
        volume: closeVol,
        slippage: 30,
      });
      exec.profitProtectPeakBooked = exec.maxFavorablePrice ?? mark;
      exec.profitProtectLastBookVolume = closeVol > 0 ? closeVol : openVolume;
      const level = exec.maxFavorablePrice;
      if (closeVol <= 0) {
        watch.profitProtectPhase = 'COMPLETE';
      } else if (settings.reEntryEnabled && level) {
        exec.profitProtectPhase = 'WATCH_REENTRY';
        exec.reEntryPivotPrice = level;
        watch.profitProtectPhase = 'WATCH_REENTRY';
        watch.reEntryPivotPrice = level;
      }
      this.syncExecToWatch(watch, exec);
      await watch.save();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Manual PP book failed #${watch.ticket}: ${msg.slice(0, 100)}`);
    }
  }

  /**
   * Re-entry trade: 0.01 lot closes in full, more books half and the rest runs on. After a full close the cycle
   * goes on: the next re-entry waits for the price to pass this peak again (or the usual rule below X).
   */
  private async lossGuardReentryBook(
    ownerId: string,
    accountId: string,
    settings: TelegramAccountProfitProtectSettings,
    watch: ManualProtectWatchDocument,
    mark: number,
    openVolume: number,
  ): Promise<void> {
    const direction = watch.side;
    const peak = peakFavorableFromMark(direction, watch.maxFavorablePrice ?? watch.entryPrice, mark);
    if (peak !== watch.maxFavorablePrice) watch.maxFavorablePrice = peak;
    const book = lossGuardReentryShouldBook({
      side: direction,
      symbol: watch.symbol,
      entryPrice: watch.entryPrice,
      peak,
      mark,
      retracePct: resolveTgBookRetracePct(settings),
      bookedPeak: watch.profitProtectPeakBooked,
    });
    if (!book) {
      if (watch.isModified()) await watch.save();
      return;
    }
    const closeVol = lossGuardReentryBookVolume(openVolume, 50);
    try {
      await this.brokers.closePosition(ownerId, accountId, { ticket: watch.ticket, volume: closeVol, slippage: 30 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Manual loss-guard re-entry book failed #${watch.ticket}: ${msg.slice(0, 100)}`);
      return;
    }
    if (closeVol > 0) {
      watch.profitProtectPeakBooked = peak;
      watch.maxFavorablePrice = mark;
      await watch.save();
      this.notify(ownerId, {
        title: `Profit protect · ${watch.symbol} ${direction} half booked`,
        body: `Re-entry booked ${closeVol} lots at ${mark} (peak ${peak}). The rest keeps running.`,
        kind: 'success',
        dedupKey: `lg:manual:book:${accountId}:${watch.ticket}:${peak}`,
      });
      return;
    }
    watch.profitProtectPhase = 'WATCH_LOSS_REENTRY';
    watch.lossGuardExitedAt = new Date();
    watch.lossGuardBackSince = undefined;
    watch.lossGuardReentryLevel = peak;
    watch.lossGuardWorstSinceExit = undefined;
    watch.lossGuardAi = false;
    await watch.save();
    this.notify(ownerId, {
      title: `Profit protect · ${watch.symbol} ${direction} closed in profit`,
      body: `Re-entry closed at ${mark} (peak ${peak}). Next re-entry when the price passes ${peak} again.`,
      kind: 'success',
      dedupKey: `lg:manual:bookfull:${accountId}:${watch.ticket}`,
    });
    this.logger.log(`Manual loss-guard re-entry booked ${watch.symbol} ${direction} #${watch.ticket} at ${mark} (peak ${peak})`);
  }

  /** Position open: fix the exit level once, then close the whole position at it while the broker SL is wider. */
  private async lossGuardMaybeExit(
    ownerId: string,
    accountId: string,
    settings: LossGuardSettings,
    watch: ManualProtectWatchDocument,
    live: { mark: number; openVolume: number; takeProfit?: number; liveStopLoss?: number },
  ): Promise<boolean> {
    const direction = watch.side;
    if (!(watch.lossGuardExitPrice && watch.lossGuardExitPrice > 0)) {
      const value = settings.bufferMode === 'usd'
        ? await this.brokers.symbolMoneyValue(ownerId, accountId, watch.symbol)
        : null;
      const levels = lossGuardLevels({
        side: direction,
        symbol: watch.symbol,
        entryPrice: watch.entryPrice,
        stopLoss: live.liveStopLoss && live.liveStopLoss > 0 ? live.liveStopLoss : watch.stopLoss,
        distance: lossGuardDistance(settings, watch.symbol, value),
        value,
      });
      if (!levels) return false;
      watch.lossGuardExitPrice = levels.exitPrice;
      watch.lossGuardStopLoss = levels.stopLoss;
      watch.lossGuardTakeProfit = live.takeProfit && live.takeProfit > 0 ? live.takeProfit : undefined;
      watch.lossGuardVolume = watch.initialOpenVolume && watch.initialOpenVolume > 0 ? watch.initialOpenVolume : live.openVolume;
      await watch.save();
    }
    const exitPrice = watch.lossGuardExitPrice;
    if (!lossGuardStopStillWide(direction, live.liveStopLoss, exitPrice)) return false;
    if (!lossGuardShouldExit(direction, live.mark, exitPrice)) return false;

    try {
      await this.brokers.closePosition(ownerId, accountId, { ticket: watch.ticket, volume: 0, slippage: 30 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Manual loss guard close failed #${watch.ticket}: ${msg.slice(0, 100)}`);
      return false;
    }
    watch.profitProtectPhase = 'WATCH_LOSS_REENTRY';
    watch.lossGuardExitedAt = new Date();
    watch.lossGuardBackSince = undefined;
    await watch.save();
    this.notify(ownerId, {
      title: `Loss guard · ${watch.symbol} ${direction} closed`,
      body: `Price reached ${exitPrice} before the SL ${watch.lossGuardStopLoss}. Re-entry when it is back past ${exitPrice}.`,
      kind: 'warn',
      dedupKey: `lg:manual:exit:${accountId}:${watch.ticket}`,
    });
    this.logger.log(`Manual loss guard exit ${watch.symbol} ${direction} #${watch.ticket} at ${live.mark} (level ${exitPrice})`);
    return true;
  }

  /** Flat after an exit: end on SL/TP touch, wait, or re-enter with the original lot, SL and TP. */
  private async runLossGuardWait(
    ownerId: string,
    accountId: string,
    settings: LossGuardSettings | undefined,
    watch: ManualProtectWatchDocument,
  ): Promise<void> {
    const direction = watch.side;
    const end = async (reason: string) => {
      await this.watches.deleteOne({ _id: watch._id }).exec();
      this.logger.log(`Manual loss guard ended ${watch.symbol} ${direction} (${reason})`);
    };
    if (!settings?.enabled || !watch.lossGuardExitPrice || !watch.lossGuardStopLoss || !watch.lossGuardExitedAt) {
      await end('disabled');
      return;
    }
    let mark = 0;
    try {
      const quote = await this.brokers.symbolQuote(ownerId, accountId, watch.symbol);
      mark = direction === 'BUY' ? quote.bid : quote.ask;
    } catch {
      return;
    }
    const state = {
      side: direction,
      symbol: watch.symbol,
      exitPrice: watch.lossGuardExitPrice,
      stopLoss: watch.lossGuardStopLoss,
      takeProfit: watch.lossGuardTakeProfit,
      exitedAt: watch.lossGuardExitedAt,
      backSince: watch.lossGuardBackSince,
      reentryLevel: watch.lossGuardReentryLevel,
      worstSinceExit: watch.lossGuardWorstSinceExit,
    };
    const aiScore = lossGuardWantsAiScore(state, mark, settings) ? await this.fusionScore(ownerId, watch.symbol) : null;
    const decision = lossGuardWaitDecision(state, mark, settings, new Date(), aiScore);
    if (decision.action === 'complete') {
      await end(decision.reason);
      this.notify(ownerId, {
        title: `Loss guard · ${watch.symbol} finished`,
        body: decision.reason === 'stop_touched'
          ? `Price touched the original SL ${watch.lossGuardStopLoss}. No more re-entries.`
          : 'Price reached the target while flat. No more re-entries.',
        kind: 'info',
        dedupKey: `lg:manual:end:${accountId}:${watch.ticket}`,
      });
      return;
    }
    if (decision.action === 'wait') {
      const next = decision.backSince ?? undefined;
      const level = decision.reentryLevel ?? undefined;
      const worst = decision.worstSinceExit ?? undefined;
      if (
        (watch.lossGuardBackSince?.getTime() ?? 0) !== (next?.getTime() ?? 0)
        || watch.lossGuardReentryLevel !== level
        || watch.lossGuardWorstSinceExit !== worst
      ) {
        watch.lossGuardBackSince = next;
        watch.lossGuardReentryLevel = level;
        watch.lossGuardWorstSinceExit = worst;
        await watch.save();
      }
      return;
    }

    const volume = watch.lossGuardVolume && watch.lossGuardVolume > 0 ? watch.lossGuardVolume : 0.01;
    const cycles = (watch.lossGuardCycles ?? 0) + 1;
    // AI re-entry: its own SL (aiReentrySlPoints away). Otherwise the original SL.
    const ai = decision.ai;
    try {
      const placed = await placeReentryOrder(this.brokers, ownerId, accountId, {
        symbol: watch.symbol,
        side: direction,
        volume,
        stop: ai ? { points: settings.aiReentrySlPoints } : { price: watch.lossGuardStopLoss },
        takeProfit: watch.lossGuardTakeProfit,
        comment: LOSS_GUARD_COMMENT,
      });
      if (placed.status === 'blocked') {
        this.notifyReentryBlocked(ownerId, accountId, watch, placed.reason);
        return;
      }
      const { ticket, entryPrice, stopLoss: reStopLoss } = placed;
      if (this.notifyStopProblem(ownerId, watch.symbol, placed)) {
        await end('re-entry without SL');
        return;
      }
      await this.watches.deleteOne({ _id: watch._id }).exec();
      await this.watches.create({
        ownerId: watch.ownerId,
        accountId: watch.accountId,
        ticket,
        symbol: watch.symbol,
        side: direction,
        entryPrice,
        stopLoss: reStopLoss,
        takeProfit: watch.lossGuardTakeProfit,
        profitProtectPhase: 'ACTIVE',
        profitProtectCycles: 0,
        lossGuardAi: ai,
        initialOpenVolume: volume,
        maxFavorablePrice: entryPrice,
        lossGuardExitPrice: watch.lossGuardExitPrice,
        lossGuardStopLoss: watch.lossGuardStopLoss,
        lossGuardTakeProfit: watch.lossGuardTakeProfit,
        lossGuardVolume: volume,
        lossGuardCycles: cycles,
        lossGuardReenteredAt: new Date(),
      });
      this.notify(ownerId, {
        title: `Loss guard · ${watch.symbol} ${direction} ${ai ? 'AI ' : ''}re-entry`,
        body: decision.ai
          ? `Fusion direction ${decision.score > 0 ? '+' : ''}${decision.score}: ${volume} lots at ${entryPrice}, SL ${reStopLoss}. Re-entry #${cycles}.`
          : `Back past ${watch.lossGuardReentryLevel ?? watch.lossGuardExitPrice}: ${volume} lots, SL ${reStopLoss}. Re-entry #${cycles}.`,
        kind: 'success',
        dedupKey: `lg:manual:re:${accountId}:${ticket}`,
      });
      this.logger.log(`Manual loss guard re-entry ${watch.symbol} ${direction} #${ticket} (cycle ${cycles}) entry ${entryPrice} SL ${reStopLoss} (${placed.stop.status})`);
    } catch (error) {
      // The order may or may not exist at the broker: never retry blindly.
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Manual loss guard re-entry failed ${watch.symbol}: ${msg.slice(0, 120)}`);
      await end('re-entry failed');
      this.notify(ownerId, {
        title: `Loss guard · ${watch.symbol} re-entry failed`,
        body: 'The re-entry order could not be confirmed, so the loss guard stopped for this trade. Check your MT5 positions.',
        kind: 'warn',
        dedupKey: `lg:manual:fail:${accountId}:${watch.ticket}`,
      });
    }
  }
}