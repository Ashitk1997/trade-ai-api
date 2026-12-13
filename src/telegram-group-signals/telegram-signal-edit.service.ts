import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { parseEnvBool } from '../config/parse-env-bool';
import { PushNotificationService } from '../notifications/push-notification.service';
import { parseTelegramGroupSignal } from './parse-telegram-group-signal.util';
import { TelegramParserTemplateService } from './telegram-parser-template.service';
import { TelegramIngestedSignal } from './schemas/telegram-ingested-signal.schema';
import { TelegramSignalRevision } from './schemas/telegram-signal-revision.schema';
import type { StandardizedTelegramSignal } from './telegram-group-signal.types';
import { trimTelegramRawMessageForDb } from './telegram-signal-db.util';
import { EditApplyResult, TelegramSignalEditApplyService } from './telegram-signal-edit-apply.service';
import {
  buildSourceMessageKey,
  classifyEdit,
  diffSignalSummaries,
  EditClassification,
  summarizeSignal,
} from './telegram-signal-revision.util';

export type EditedMessageInput = {
  ownerId: string;
  groupId: string;
  groupName: string;
  messageId: number;
  senderId: string;
  messageTimestamp: number;
  editDate: number;
  text: string;
};

/**
 * Records edits of monitored Telegram messages (TELEGRAM_EDIT_TRACKING, default off).
 * Record-and-notify. Edits never place or close orders. A stop-loss/target edit may modify open
 * positions only through TelegramSignalEditApplyService (TELEGRAM_EDIT_APPLY + customer opt-in).
 */
@Injectable()
export class TelegramSignalEditService {
  private readonly logger = new Logger(TelegramSignalEditService.name);

  constructor(
    @InjectModel(TelegramIngestedSignal.name) private readonly records: Model<TelegramIngestedSignal>,
    @InjectModel(TelegramSignalRevision.name) private readonly revisions: Model<TelegramSignalRevision>,
    private readonly pushNotify: PushNotificationService,
    private readonly config: ConfigService,
    @Optional() private readonly applier?: TelegramSignalEditApplyService,
    @Optional() private readonly parserTemplates?: TelegramParserTemplateService,
  ) {}

  enabled(): boolean {
    return parseEnvBool(this.config.get<string>('TELEGRAM_EDIT_TRACKING'), false);
  }

  async recordEdit(input: EditedMessageInput): Promise<EditClassification | undefined> {
    if (!this.enabled()) return undefined;
    const ownerOid = new Types.ObjectId(input.ownerId);
    const original = await this.records
      .findOne({ ownerId: ownerOid, groupId: input.groupId, messageId: input.messageId })
      .exec();

    const parseInput = {
      text: input.text,
      groupId: input.groupId,
      groupName: input.groupName,
      messageId: input.messageId,
      senderId: input.senderId,
      messageTimestamp: input.messageTimestamp,
      ingestKind: 'live' as const,
    };
    const parsed = this.parserTemplates
      ? await this.parserTemplates.parseSignal(input.ownerId, parseInput)
      : parseTelegramGroupSignal(parseInput);
    const edited = 'rejected' in parsed ? undefined : summarizeSignal(parsed);
    const originalWasSignal = Boolean(original && original.status !== 'REJECTED');
    const before = originalWasSignal && original ? summarizeSignal(original.payload as StandardizedTelegramSignal) : undefined;
    const changes = diffSignalSummaries(before, edited);
    const classification = classifyEdit({ originalWasSignal, editedIsSignal: Boolean(edited), changes });
    const executedBefore = (original?.tradeExecutions?.length ?? 0) > 0 || Boolean(original?.tradeTicket);

    let revisionId: Types.ObjectId;
    try {
      const created = await this.revisions.create({
        ownerId: ownerOid,
        groupId: input.groupId,
        messageId: input.messageId,
        sourceMessageKey: buildSourceMessageKey(input.groupId, input.messageId),
        editDate: input.editDate,
        rawMessage: trimTelegramRawMessageForDb(input.text),
        originalSignalId: original?._id,
        originalStatus: original?.status,
        executedBefore,
        parsed: edited,
        parseError: 'rejected' in parsed ? parsed.reason?.slice(0, 240) : undefined,
        changes,
        classification,
      });
      revisionId = created._id as Types.ObjectId;
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) return undefined; // same edit delivered twice
      throw error;
    }

    if (classification === 'not_a_signal' || classification === 'no_trading_change') return classification;
    const symbol = edited?.symbol ?? before?.symbol ?? 'signal';
    // Runs once per edit: the unique revision index above already rejected a repeated delivery.
    let applied: EditApplyResult[] = [];
    if (classification === 'signal_modified' && executedBefore && original && edited && this.applier && !('rejected' in parsed)) {
      applied = await this.applier.apply({
        ownerId: input.ownerId,
        revisionId,
        original: original.toObject() as never,
        edited: parsed,
        changes,
      });
    }
    const body = this.describe(classification, changes, executedBefore, applied);
    this.logger.log(`TG edit ${input.groupId}/${input.messageId} owner ${input.ownerId}: ${classification} [${changes.join(',')}]`);
    this.pushNotify.notifyOwner(input.ownerId, {
      title: `TG signal edited · ${symbol}`,
      body,
      kind: executedBefore ? 'warn' : 'info',
      source: 'telegram-signal',
      href: '/telegram-group-signals',
      dedupKey: `tg:edit:${input.groupId}:${input.messageId}:${input.editDate}`,
    });
    return classification;
  }

  async listForOwner(ownerId: string, limit = 50) {
    const rows = await this.revisions
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .sort({ createdAt: -1 })
      .limit(Math.min(Math.max(1, limit), 200))
      .lean()
      .exec();
    return rows.map((row) => ({
      id: String(row._id),
      groupId: row.groupId,
      messageId: row.messageId,
      sourceMessageKey: row.sourceMessageKey,
      editDate: row.editDate,
      classification: row.classification,
      changes: row.changes,
      executedBefore: row.executedBefore,
      originalStatus: row.originalStatus ?? null,
      parsed: row.parsed ?? null,
      parseError: row.parseError ?? null,
      rawMessage: row.rawMessage,
      applyResults: row.applyResults ?? [],
    }));
  }

  private describe(
    classification: EditClassification,
    changes: string[],
    executedBefore: boolean,
    applied: EditApplyResult[] = [],
  ): string {
    const done = applied.filter((row) => row.status === 'applied');
    const suffix = applied.length > 0
      ? ` Applied to ${done.length} of ${applied.length} position(s)`
        + (done.length ? ` (${done.map((r) => `#${r.ticket}${r.stopLoss ? ` SL ${r.stopLoss}` : ''}${r.takeProfit ? ` TP ${r.takeProfit}` : ''}`).join(', ')})` : '')
        + '; the rest were left unchanged. Review open positions.'
      : executedBefore
        ? ' Orders from the original message were NOT changed automatically; review open positions.'
        : ' No order was placed from this edit.';
    switch (classification) {
      case 'became_signal':
        return `An edited message is now a complete signal.${suffix}`;
      case 'signal_modified':
        return `Signal changed: ${changes.join(', ')}.${suffix}`;
      case 'signal_invalidated':
        return `The signal message was edited and no longer reads as a signal (possible cancellation).${suffix}`;
      default:
        return `Signal message edited.${suffix}`;
    }
  }
}
