import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { parseEnvBool } from '../config/parse-env-bool';
import { TelegramIngestedSignal } from './schemas/telegram-ingested-signal.schema';
import { TelegramSignalRevision } from './schemas/telegram-signal-revision.schema';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import type { StandardizedTelegramSignal } from './telegram-group-signal.types';
import { editIsApplicable, planEditApplication } from './telegram-signal-edit-apply.util';
import type { SignalChange } from './telegram-signal-revision.util';

export type EditApplyResult = {
  accountId: string;
  ticket: number;
  status: 'applied' | 'skipped' | 'failed';
  stopLoss?: number;
  takeProfit?: number;
  reason?: string;
};

type OriginalRecord = Pick<TelegramIngestedSignal, 'payload' | 'tradeExecutions'> & { _id: Types.ObjectId };

/**
 * Applies stop-loss / target edits of an executed Telegram signal to its open positions.
 * Two switches must both be on: TELEGRAM_EDIT_APPLY (server) and the customer's applySignalEdits.
 * Never places, closes or resends orders; never widens a stop; never touches pending orders,
 * Smart Order rows, or edits that change symbol, side or entry.
 */
@Injectable()
export class TelegramSignalEditApplyService {
  private readonly logger = new Logger(TelegramSignalEditApplyService.name);

  constructor(
    @InjectModel(TelegramUserLink.name) private readonly links: Model<TelegramUserLink>,
    @InjectModel(TelegramIngestedSignal.name) private readonly records: Model<TelegramIngestedSignal>,
    @InjectModel(TelegramSignalRevision.name) private readonly revisions: Model<TelegramSignalRevision>,
    private readonly brokers: BrokerAccountService,
    private readonly config: ConfigService,
  ) {}

  enabled(): boolean {
    return parseEnvBool(this.config.get<string>('TELEGRAM_EDIT_APPLY'), false);
  }

  async customerOptedIn(ownerId: string): Promise<boolean> {
    const link = await this.links
      .findOne({ ownerId: new Types.ObjectId(ownerId) })
      .select('applySignalEdits')
      .lean()
      .exec();
    return Boolean(link?.applySignalEdits);
  }

  async setCustomerOptIn(ownerId: string, applySignalEdits: boolean): Promise<{ applySignalEdits: boolean; serverEnabled: boolean }> {
    await this.links
      .updateOne({ ownerId: new Types.ObjectId(ownerId) }, { $set: { applySignalEdits } })
      .exec();
    return { applySignalEdits: await this.customerOptedIn(ownerId), serverEnabled: this.enabled() };
  }

  /** Returns per-position results (empty when the feature is off for this customer). Never throws. */
  async apply(input: {
    ownerId: string;
    revisionId: Types.ObjectId;
    original: OriginalRecord;
    edited: StandardizedTelegramSignal;
    changes: SignalChange[];
  }): Promise<EditApplyResult[]> {
    try {
      if (!this.enabled() || !editIsApplicable(input.changes)) return [];
      if (!(await this.customerOptedIn(input.ownerId))) return [];
      const results = await this.applyToPositions(input);
      if (results.length > 0) {
        await this.revisions.updateOne({ _id: input.revisionId }, { $set: { applyResults: results } }).exec();
      }
      return results;
    } catch (error) {
      this.logger.error(`Edit apply failed for owner ${input.ownerId}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  private async applyToPositions(input: {
    ownerId: string;
    original: OriginalRecord;
    edited: StandardizedTelegramSignal;
    changes: SignalChange[];
  }): Promise<EditApplyResult[]> {
    const { ownerId, original, edited, changes } = input;
    const originalLevels = original.payload as StandardizedTelegramSignal;
    const results: EditApplyResult[] = [];
    const snapshots = new Map<string, Awaited<ReturnType<BrokerAccountService['listOpenPositions']>>['positions']>();

    for (const exec of original.tradeExecutions ?? []) {
      const accountId = String(exec.accountId);
      const ticket = exec.tradeTicket;
      const row: EditApplyResult = { accountId, ticket, status: 'skipped' };
      results.push(row);
      if (exec.tradePending) {
        row.reason = 'Pending orders are not changed by edits.';
        continue;
      }
      try {
        if (!snapshots.has(accountId)) {
          const snap = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
          snapshots.set(accountId, snap.positions);
        }
        const pos = snapshots.get(accountId)!.find((p) => p.ticket === ticket);
        if (!pos) {
          row.reason = 'Position is no longer open.';
          continue;
        }
        const quote = await this.brokers.symbolQuote(ownerId, accountId, pos.symbol);
        const plan = planEditApplication({
          changes,
          original: originalLevels,
          edited,
          position: { side: pos.side, stopLoss: pos.stopLoss, takeProfit: pos.takeProfit, bid: quote.bid, ask: quote.ask },
          smartOrder: exec.smartStopLoss !== undefined,
        });
        if (plan.stopLoss === undefined && plan.takeProfit === undefined) {
          row.reason = plan.skipped.join(' ') || 'Nothing to change.';
          continue;
        }
        // Send both levels explicitly so the unchanged one is kept as it is on the broker.
        await this.brokers.modifyOrder(ownerId, accountId, {
          ticket,
          stopLoss: plan.stopLoss ?? (pos.stopLoss && pos.stopLoss > 0 ? pos.stopLoss : undefined),
          takeProfit: plan.takeProfit ?? (pos.takeProfit && pos.takeProfit > 0 ? pos.takeProfit : undefined),
        });
        row.status = 'applied';
        row.stopLoss = plan.stopLoss;
        row.takeProfit = plan.takeProfit;
        if (plan.skipped.length) row.reason = plan.skipped.join(' ');
        if (plan.stopLoss !== undefined) {
          await this.records
            .updateOne(
              { _id: original._id, 'tradeExecutions.tradeTicket': ticket },
              { $set: { 'tradeExecutions.$.currentStopLoss': plan.stopLoss } },
            )
            .exec();
        }
        this.logger.log(
          `TG edit applied: acct ${accountId.slice(-6)} ticket ${ticket} SL ${plan.stopLoss ?? '-'} TP ${plan.takeProfit ?? '-'}`,
        );
      } catch (error) {
        row.status = 'failed';
        row.reason = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      }
    }
    return results;
  }
}
