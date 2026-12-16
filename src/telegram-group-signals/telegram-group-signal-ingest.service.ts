import { SymbolAccessService } from '../symbols/symbol-access.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { parseTelegramGroupSignal } from './parse-telegram-group-signal.util';
import { TelegramParserTemplateService } from './telegram-parser-template.service';
import { TelegramIngestedSignal } from './schemas/telegram-ingested-signal.schema';
import { TelegramIngestKind, StandardizedTelegramSignal } from './telegram-group-signal.types';
import { TelegramGroupSignalExecutionService } from './telegram-group-signal-execution.service';
import {
  isSignalFollowUpMessage,
  parseFollowUpDirection,
} from './telegram-group-signal-follow-up.util';
import { telegramChatIdAliases } from './telegram-chat-id.util';
import { PushNotificationService } from '../notifications/push-notification.service';
import {
  buildTgRejectedVoice,
  buildTgSignalOkVoice,
  buildTgTradeFailedVoice,
} from '../notifications/push-voice-alert.script';
import {
  telegramRejectedPayloadForDb,
  telegramSignalPayloadForDb,
  trimTelegramRawMessageForDb,
} from './telegram-signal-db.util';

export type IngestMessageInput = {
  ownerId: string;
  groupId: string;
  groupName: string;
  messageId: number;
  senderId: string;
  messageTimestamp: number;
  text: string;
  ingestKind: TelegramIngestKind;
  replyToMessageId?: number;
};

@Injectable()
export class TelegramGroupSignalIngestService {
  private readonly logger = new Logger(TelegramGroupSignalIngestService.name);

  constructor(
    @InjectModel(TelegramIngestedSignal.name)
    private readonly records: Model<TelegramIngestedSignal>,
    private readonly execution: TelegramGroupSignalExecutionService,
    private readonly pushNotify: PushNotificationService,
    @Optional() private readonly parserTemplates?: TelegramParserTemplateService,
    @Optional() private readonly symbolAccess?: SymbolAccessService,
  ) {}

  async ingest(input: IngestMessageInput): Promise<StandardizedTelegramSignal | undefined> {
    const ownerOid = new Types.ObjectId(input.ownerId);
    const existing = await this.records
      .findOne({
        ownerId: ownerOid,
        groupId: input.groupId,
        messageId: input.messageId,
      })
      .exec();
    if (existing) {
      this.logger.debug(`Duplicate telegram message ${input.groupId}/${input.messageId}`);
      return undefined;
    }

    const allowEntryOnly = input.ingestKind === 'live'
      && await this.execution.isSmartOrderActive(input.ownerId);
    const parseInput = {
      text: input.text,
      groupId: input.groupId,
      groupName: input.groupName,
      messageId: input.messageId,
      senderId: input.senderId,
      messageTimestamp: input.messageTimestamp,
      ingestKind: input.ingestKind,
      allowEntryOnly,
    };
    const parsed = this.parserTemplates
      ? await this.parserTemplates.parseSignal(input.ownerId, parseInput)
      : parseTelegramGroupSignal(parseInput);

    const followUp =
      'rejected' in parsed
        ? await this.tryFollowUpFromReply(ownerOid, input)
        : undefined;
    const resolved = followUp?.signal;

    if ('rejected' in parsed && !resolved) {
      const followUpHint =
        isSignalFollowUpMessage(input.text) && !input.replyToMessageId
          ? 'Follow-up must reply to the original signal message.'
          : isSignalFollowUpMessage(input.text)
            ? 'Follow-up: original signal not found (reply must point to a saved BUY/SELL with SL+TP).'
            : undefined;
      const stripped = input.text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '');
      const sym = stripped.match(/[#\uFF03]?\s*(XAUUSD|XAU|GOLD)\b/i) ?? stripped.match(/\b([A-Z]{3,12})\b/);
      const side = stripped.match(/\b(BUY|SELL)\b/i);
      const hintSymbol = sym
        ? (sym[1].toUpperCase() === 'GOLD' || sym[1].toUpperCase() === 'XAU' ? 'XAUUSD' : sym[1].toUpperCase())
        : 'UNKNOWN';
      const rawSide = side?.[1]?.toUpperCase();
      const hintDirection: 'BUY' | 'SELL' =
        rawSide === 'BUY' || rawSide === 'SELL' ? rawSide : 'BUY';

      await this.records.create({
        ownerId: ownerOid,
        groupId: input.groupId,
        messageId: input.messageId,
        ingestKind: input.ingestKind,
        status: 'REJECTED',
        payload: telegramRejectedPayloadForDb({
          symbol: hintSymbol,
          direction: hintDirection,
          groupId: input.groupId,
          groupName: input.groupName,
          messageId: input.messageId,
          senderId: input.senderId,
          messageTimestamp: input.messageTimestamp,
          ingestKind: input.ingestKind,
        }),
        rejectReason: (followUpHint ?? parsed.reason)?.slice(0, 240),
        rawMessage: trimTelegramRawMessageForDb(parsed.rawMessage),
      });
      const rejectReason = (followUpHint ?? parsed.reason ?? 'Could not parse signal.').slice(
        0,
        240,
      );
      if (await this.symbolHidden(input.ownerId, hintSymbol)) return undefined;
      this.pushNotify.notifyOwner(input.ownerId, {
        title: `TG signal rejected · ${hintSymbol}`,
        body: rejectReason,
        kind: 'warn',
        source: 'telegram-signal',
        href: '/telegram-group-signals',
        dedupKey: `tg:reject:${input.groupId}:${input.messageId}`,
        voiceSpeech: buildTgRejectedVoice(hintSymbol, rejectReason),
      });
      return undefined;
    }

    let signal: StandardizedTelegramSignal;
    if (resolved) {
      signal = resolved;
    } else if ('rejected' in parsed) {
      return undefined;
    } else {
      signal = parsed;
    }

    const saved = await this.records.create({
      ownerId: ownerOid,
      groupId: input.groupId,
      messageId: input.messageId,
      ingestKind: input.ingestKind,
      status: 'RECEIVED',
      payload: telegramSignalPayloadForDb(signal),
      rawMessage: trimTelegramRawMessageForDb(signal.rawMessage),
    });

    if (input.ingestKind === 'live') {
      // A follow-up reply carries no levels: the template switch is checked on the signal it replies to.
      const templateOff = await this.parserTemplates?.autoTradeBlockReason(
        input.ownerId,
        input.groupId,
        followUp?.parentText ?? input.text,
      );
      if (templateOff) {
        this.logger.log(`${templateOff} ${signal.symbol} ${signal.direction} · ${input.groupName} · msg ${input.messageId}`);
      } else {
        await this.execution.maybeExecuteLive(input.ownerId, signal, {
          groupId: input.groupId,
          messageId: input.messageId,
        });
      }
      saved.status = 'NOTIFIED';
      saved.payload = { ...telegramSignalPayloadForDb(signal), status: 'NOTIFIED' };
      await saved.save();

      const afterExec = await this.records
        .findById(saved._id)
        .select('tradeExecutionError tradeExecutions')
        .lean();
      const execErr = afterExec?.tradeExecutionError?.trim();
      const hadOrders = (afterExec?.tradeExecutions?.length ?? 0) > 0;
      if (!hadOrders && (await this.symbolHidden(input.ownerId, signal.symbol))) {
        // Switched off under My symbols: the signal is stored, but nobody is alerted.
      } else if (execErr) {
        this.pushNotify.notifyOwner(input.ownerId, {
          title: `TG trade failed · ${signal.symbol}`,
          body: execErr.slice(0, 240),
          kind: 'error',
          source: 'telegram-signal',
          href: '/telegram-group-signals',
          dedupKey: `tg:exec:${input.groupId}:${input.messageId}`,
          voiceSpeech: buildTgTradeFailedVoice(signal.symbol, execErr),
        });
      } else if (!hadOrders) {
        this.pushNotify.notifyOwner(input.ownerId, {
          title: `TG signal · ${signal.symbol}`,
          body: `${signal.direction} · ${input.groupName}${templateOff ? ` · ${templateOff}` : ''}`,
          kind: 'success',
          source: 'telegram-signal',
          href: '/telegram-group-signals',
          dedupKey: `tg:ok:${input.groupId}:${input.messageId}`,
          voiceSpeech: buildTgSignalOkVoice(signal.symbol, signal.direction, input.groupName, {
            entry: signal.entry,
            stopLoss: signal.stopLoss ?? undefined,
            targets: signal.targets,
          }),
        });
      }
    }

    this.logger.log(
      `Telegram signal ${signal.symbol} ${signal.direction} · group ${input.groupName} · msg ${input.messageId}`,
    );
    return signal;
  }

  private async symbolHidden(ownerId: string, symbol: string): Promise<boolean> {
    if (!this.symbolAccess) return false;
    return !(await this.symbolAccess.visibleTo(ownerId))(symbol);
  }

  private async tryFollowUpFromReply(
    ownerOid: Types.ObjectId,
    input: IngestMessageInput,
  ): Promise<{ signal: StandardizedTelegramSignal; parentText: string } | undefined> {
    if (!input.replyToMessageId || !isSignalFollowUpMessage(input.text)) return undefined;

    const groupKeys = telegramChatIdAliases(input.groupId);
    const parent = await this.records
      .findOne({
        ownerId: ownerOid,
        groupId: { $in: groupKeys },
        messageId: input.replyToMessageId,
        status: { $in: ['RECEIVED', 'NOTIFIED'] },
      })
      .exec();

    const base = parent?.payload;
    if (!base?.symbol || !base.stopLoss || !base.targets?.length) {
      this.logger.warn(
        `TG follow-up ignored: no parent signal for reply ${input.replyToMessageId} (${input.groupId})`,
      );
      return undefined;
    }

    const direction = parseFollowUpDirection(input.text) ?? base.direction;
    const signal: StandardizedTelegramSignal = {
      ...base,
      direction,
      status: 'RECEIVED',
      rawMessage: input.text.trim(),
      ingestKind: input.ingestKind,
      source: {
        ...base.source,
        groupId: input.groupId,
        groupName: input.groupName,
        messageId: input.messageId,
        senderId: input.senderId,
        messageTimestamp: input.messageTimestamp,
        replyToMessageId: input.replyToMessageId,
      },
    };

    this.logger.log(
      `Telegram follow-up ${signal.symbol} ${signal.direction} (parent msg ${input.replyToMessageId}) · ${input.messageId}`,
    );
    return { signal, parentText: parent?.rawMessage ?? '' };
  }
}