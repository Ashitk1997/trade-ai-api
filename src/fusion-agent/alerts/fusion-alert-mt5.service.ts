import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TelegramGroupSignalExecutionService } from '../../telegram-group-signals/telegram-group-signal-execution.service';
import { AlertSettingsDocument } from '../settings/schemas/alert-settings.schema';
import { SymbolFusionResult } from '../sentiment/fusion.service';
import { AlertEvent } from './schemas/alert-event.schema';
import { fusionEntryTolerancePrice } from '../common/fusion-levels.util';
import { fusionMessageId, fusionResultToSignal, resolveFusionMt5Targets } from './fusion-mt5.util';
import { fusionStrategyDisplayName } from '../common/strategy-display.util';
import { TelegramGroupSignalNotifierService } from '../../telegram-group-signals/telegram-group-signal-notifier.service';
@Injectable()
export class FusionAlertMt5Service {
  private readonly logger = new Logger(FusionAlertMt5Service.name);

  constructor(
    private readonly mt5: TelegramGroupSignalExecutionService,
    private readonly tgNotifier: TelegramGroupSignalNotifierService,
    @InjectModel(AlertEvent.name) private readonly alerts: Model<AlertEvent>,
  ) {}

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

    const strat = fusionStrategyDisplayName(result);
    signal.rawMessage = strat ? `${strat} · ${signal.rawMessage}` : signal.rawMessage;

    const messageId = fusionMessageId(alertId);
    const tolPips = settings.mt5AutoTradeEntryTolerancePoints ?? 3;
    const r = await this.mt5.executeWithTargets(ownerId, signal, targets, {
      groupId: 'fusion-agent',
      messageId,
      omitTakeProfit: settings.mt5AutoTradeOmitTakeProfit !== false,
      tolerancePoints: fusionEntryTolerancePrice(result.symbol, tolPips),
      updateLinkOnError: false,
    });

    const patch: Record<string, unknown> = {
      mt5AutoTradeAt: new Date(),
    };
    if (r.executions.length) {
      patch.mt5TradeExecutions = r.executions;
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