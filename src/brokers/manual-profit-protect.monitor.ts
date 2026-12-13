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
  resolveTgReEntryVolume,
  shouldTgBookProfit,
  shouldTgFullCloseFromPeak,
  tgOppositeMove,
  tgReEntryReady,
  tgReEntryStopLoss,
  updateExecPeak,
} from '../telegram-group-signals/telegram-profit-protect.util';
import type { TelegramAccountProfitProtectSettings } from '../telegram-group-signals/telegram-profit-protect.types';
import type { TelegramSignalTradeExecution } from '../telegram-group-signals/schemas/telegram-ingested-signal.schema';
import { partialCloseVolume } from '../auto-trade/profit-protect.util';
import { roundPrice } from '../auto-trade/auto-trade-risk.util';
import { targetLevelHit } from '../telegram-group-signals/tg-exit-classify.util';
import {
  lossGuardDistance,
  lossGuardLevels,
  lossGuardShouldExit,
  lossGuardStopStillWide,
  lossGuardWaitDecision,
  type LossGuardSettings,
} from '../auto-trade/loss-guard.util';
import { PushNotificationService } from '../notifications/push-notification.service';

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
          await this.runLossGuardWait(ownerId, accountId, settings.lossGuard, watch);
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

    if (settings.lossGuard?.enabled && !watch.lossGuardDone) {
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
        const sl = roundPrice(symbol, tgReEntryStopLoss(direction, mark, settings.reEntrySlPoints));
        const reVol = resolveTgReEntryVolume(settings, openVolume, exec.profitProtectLastBookVolume);
        const placed = await this.brokers.placeOrder(ownerId, accountId, {
          symbol,
          orderType: direction === 'BUY' ? 'MARKET_BUY' : 'MARKET_SELL',
          side: direction,
          volume: reVol,
          stopLoss: sl,
          takeProfit,
        });
        const ticket = placed.execution.order;
        if (ticket == null) return;
        await this.watches.deleteOne({ _id: watch._id }).exec();
        await this.watches.create({
          ownerId: watch.ownerId,
          accountId: watch.accountId,
          ticket,
          symbol,
          side: direction,
          entryPrice: mark,
          stopLoss: sl,
          takeProfit,
          profitProtectPhase: 'ACTIVE',
          profitProtectCycles: (exec.profitProtectCycles ?? 0) + 1,
          initialOpenVolume: reVol,
          maxFavorablePrice: mark,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Manual PP re-entry failed: ${msg.slice(0, 100)}`);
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
    const decision = lossGuardWaitDecision(
      {
        side: direction,
        exitPrice: watch.lossGuardExitPrice,
        stopLoss: watch.lossGuardStopLoss,
        takeProfit: watch.lossGuardTakeProfit,
        exitedAt: watch.lossGuardExitedAt,
        backSince: watch.lossGuardBackSince,
      },
      mark,
      settings,
    );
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
      if ((watch.lossGuardBackSince?.getTime() ?? 0) !== (next?.getTime() ?? 0)) {
        watch.lossGuardBackSince = next;
        await watch.save();
      }
      return;
    }

    const volume = watch.lossGuardVolume && watch.lossGuardVolume > 0 ? watch.lossGuardVolume : 0.01;
    const cycles = (watch.lossGuardCycles ?? 0) + 1;
    try {
      const placed = await this.brokers.placeOrder(ownerId, accountId, {
        symbol: watch.symbol,
        orderType: direction === 'BUY' ? 'MARKET_BUY' : 'MARKET_SELL',
        side: direction,
        volume,
        stopLoss: watch.lossGuardStopLoss,
        takeProfit: watch.lossGuardTakeProfit,
        comment: LOSS_GUARD_COMMENT,
      });
      const ticket = placed.execution.order;
      if (ticket == null) throw new Error('broker returned no ticket');
      await this.watches.deleteOne({ _id: watch._id }).exec();
      await this.watches.create({
        ownerId: watch.ownerId,
        accountId: watch.accountId,
        ticket,
        symbol: watch.symbol,
        side: direction,
        entryPrice: mark,
        stopLoss: watch.lossGuardStopLoss,
        takeProfit: watch.lossGuardTakeProfit,
        profitProtectPhase: 'ACTIVE',
        profitProtectCycles: 0,
        initialOpenVolume: volume,
        maxFavorablePrice: mark,
        lossGuardExitPrice: watch.lossGuardExitPrice,
        lossGuardStopLoss: watch.lossGuardStopLoss,
        lossGuardTakeProfit: watch.lossGuardTakeProfit,
        lossGuardVolume: volume,
        lossGuardCycles: cycles,
        lossGuardReenteredAt: new Date(),
      });
      this.notify(ownerId, {
        title: `Loss guard · ${watch.symbol} ${direction} re-entry`,
        body: `Back past ${watch.lossGuardExitPrice}: ${volume} lots, SL ${watch.lossGuardStopLoss}. Re-entry #${cycles}.`,
        kind: 'success',
        dedupKey: `lg:manual:re:${accountId}:${ticket}`,
      });
      this.logger.log(`Manual loss guard re-entry ${watch.symbol} ${direction} #${ticket} (cycle ${cycles})`);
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