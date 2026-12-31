import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TelegramGroupSignalExecutionService } from '../../telegram-group-signals/telegram-group-signal-execution.service';
import type { TelegramAutoTradeTarget } from '../../telegram-group-signals/telegram-auto-trade-targets.util';
import { BrokerAccountService } from '../../brokers/broker-account.service';
import { AlertSettingsDocument } from '../settings/schemas/alert-settings.schema';
import { SymbolFusionResult } from '../sentiment/fusion.service';
import { AlertEvent } from './schemas/alert-event.schema';
import { fusionEntryTolerancePrice } from '../common/fusion-levels.util';
import { fusionMessageId, fusionResultToSignal, resolveFusionMt5Targets } from './fusion-mt5.util';
import { hasRunningFusionTrade, type EarlierFusionAlert, type LiveOrder } from './fusion-open-trade.util';
import { fusionStrategyDisplayName } from '../common/strategy-display.util';
import { TelegramGroupSignalNotifierService } from '../../telegram-group-signals/telegram-group-signal-notifier.service';
@Injectable()
export class FusionAlertMt5Service {
  private readonly logger = new Logger(FusionAlertMt5Service.name);

  constructor(
    private readonly mt5: TelegramGroupSignalExecutionService,
    private readonly tgNotifier: TelegramGroupSignalNotifierService,
    @InjectModel(AlertEvent.name) private readonly alerts: Model<AlertEvent>,
    private readonly brokers: BrokerAccountService,
  ) {}

  /**
   * Accounts where no Fusion trade of the same symbol and side (any timeframe) is still running.
   * If the account cannot be read the entry is skipped: a missed trade is safer than a doubled one.
   */
  private async freeTargets(
    ownerId: string,
    alertId: string,
    result: SymbolFusionResult,
    targets: TelegramAutoTradeTarget[],
  ): Promise<{ free: TelegramAutoTradeTarget[]; skipped: string[] }> {
    const earlier = await this.alerts
      .find({
        ownerId,
        symbol: result.symbol,
        decision: result.decision,
        _id: { $ne: alertId },
        mt5AutoTradeAt: { $ne: null },
      })
      .sort({ createdAt: -1 })
      .limit(500)
      .select('_id mt5TradeExecutions')
      .lean<EarlierFusionAlert[]>();
    if (!earlier.length) return { free: targets, skipped: [] };

    const free: TelegramAutoTradeTarget[] = [];
    const skipped: string[] = [];
    for (const target of targets) {
      const acct = `account …${target.accountId.slice(-6)}`;
      let live: LiveOrder[];
      try {
        live = await this.brokers.readLiveOrders(ownerId, target.accountId);
      } catch (e) {
        skipped.push(`${acct}: could not check open trades (${(e as Error).message.slice(0, 100)})`);
        continue;
      }
      if (hasRunningFusionTrade(target, earlier, live)) {
        skipped.push(`${acct}: a Fusion ${result.symbol} ${result.decision} trade is already running`);
      } else {
        free.push(target);
      }
    }
    return { free, skipped };
  }

  async maybeExecuteNewAlert(
    ownerId: string,
    alertId: string,
    result: SymbolFusionResult,
    settings: AlertSettingsDocument,
  ): Promise<void> {
    if (!settings.mt5AutoTradeEnabled) return;
    const targets = resolveFusionMt5Targets(settings);
    if (!targets.length) {
      this.logger.debug(`Fusion MT5 skip: no accounts configured owner=${ownerId}`);
      return;
    }

    const signal = fusionResultToSignal(result, alertId);
    if (!signal) {
      const err = 'Missing entry/SL/TP for MT5';
      await this.alerts.updateOne(
        { _id: alertId, ownerId },
        { $set: { mt5AutoTradeError: err } },
      );
      void this.tgNotifier.maybeNotifyAutoTradeFailed(ownerId, {
        symbol: result.symbol,
        direction: result.decision === 'WAIT' ? undefined : result.decision,
        error: err,
        groupId: 'fusion-agent',
        messageId: fusionMessageId(alertId),
      });
      return;
    }

    const { free, skipped } = settings.mt5AutoTradeEveryAlert
      ? { free: targets, skipped: [] }
      : await this.freeTargets(ownerId, alertId, result, targets);
    if (skipped.length) {
      this.logger.log(`Fusion MT5 not opened for alert=${alertId}: ${skipped.join('; ')}`);
    }
    if (!free.length) {
      await this.alerts.updateOne(
        { _id: alertId, ownerId },
        { $set: { mt5AutoTradeError: `No new trade. ${skipped.join('; ')}` } },
      );
      return;
    }

    const strat = fusionStrategyDisplayName(result);
    signal.rawMessage = strat ? `${strat} · ${signal.rawMessage}` : signal.rawMessage;

    const messageId = fusionMessageId(alertId);
    const tolPips = settings.mt5AutoTradeEntryTolerancePoints ?? 3;
    const r = await this.mt5.executeWithTargets(ownerId, signal, free, {
      groupId: 'fusion-agent',
      messageId,
      // SL trail or no profit protection: the last target must be at the broker, nothing else ends the trade in profit.
      omitTakeProfit: !settings.slTrail && free.every((t) => t.profitProtect?.enabled) && settings.mt5AutoTradeOmitTakeProfit !== false,
      tolerancePoints: fusionEntryTolerancePrice(result.symbol, tolPips),
      updateLinkOnError: false,
      retryInvalidPrice: true,
    });

    const patch: Record<string, unknown> = {
      mt5AutoTradeAt: new Date(),
    };
    if (r.executions.length) {
      const off = new Set(free.filter((t) => !t.profitProtect?.enabled).map((t) => t.accountId));
      patch.mt5TradeExecutions = r.executions.map((e) => (off.has(String(e.accountId)) ? { ...e, profitProtectOff: true } : e));
      patch.mt5AutoTradeError = undefined;
      this.logger.log(
        `Fusion MT5 ${result.symbol} ${result.decision} alert=${alertId} tickets=${r.executions.map(e => e.tradeTicket).join(',')}`,
      );
    } else {
      patch.mt5AutoTradeError = r.error ?? 'No order placed';
    }
    await this.alerts.updateOne(
      { _id: alertId, ownerId },
      r.executions.length ? { $set: patch, $unset: { mt5AutoTradeError: 1 } } : { $set: patch },
    );
  }
}