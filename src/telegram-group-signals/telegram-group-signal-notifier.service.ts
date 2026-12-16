import { isSymbolBlockMessage } from '../symbols/symbol-access.util';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { TelegramAlertService } from '../auto-trade/telegram-alert.service';
import {
  AlertSettingsDoc,
  AlertSettingsDocument,
} from '../fusion-agent/settings/schemas/alert-settings.schema';
import { StandardizedTelegramSignal } from './telegram-group-signal.types';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { formatTgAutoTradeFailedTelegramMessage } from './telegram-tg-lifecycle-notify.util';

const DEDUP_TTL_MS = 5 * 60 * 1000;

@Injectable()
export class TelegramGroupSignalNotifierService {
  private readonly logger = new Logger(TelegramGroupSignalNotifierService.name);
  private readonly sentDedup = new Map<string, number>();

  constructor(
    private readonly telegram: TelegramAlertService,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
    @InjectModel(AlertSettingsDoc.name)
    private readonly alertSettings: Model<AlertSettingsDocument>,
  ) {}

  /** Group signals are ingested only — not mirrored to the bot chat (push + UI still alert). */
  async maybeNotifyLive(_ownerId: string, _signal: StandardizedTelegramSignal): Promise<void> {
    return;
  }

  async maybeNotifyAutoTradeFailed(
    ownerId: string,
    input: {
      symbol: string;
      direction?: 'BUY' | 'SELL';
      error: string;
      groupId: string;
      messageId: number;
      accountHint?: string;
      sourceLabel?: string;
    },
  ): Promise<void> {
    const error = input.error.replace(/\s+/g, ' ').trim();
    if (!error) return;
    // Refused only because the symbol is switched off: the user asked for no alerts on it.
    if (isSymbolBlockMessage(error)) return;
    if (!this.telegram.hasBotToken()) return;

    const chatId = await this.resolveLogChatId(ownerId);
    if (!chatId) return;

    const fingerprint = error.slice(0, 96).toLowerCase();
    const acctKey = (input.accountHint ?? '').slice(-8);
    const dedupKey = `tg:fail:${ownerId}:${input.groupId}:${input.messageId}:${acctKey}:${fingerprint}`;
    if (!this.rememberDedup(dedupKey)) return;

    const text = formatTgAutoTradeFailedTelegramMessage({
      symbol: input.symbol,
      direction: input.direction,
      error,
      accountHint: input.accountHint,
      sourceLabel: input.sourceLabel ?? (input.groupId === 'fusion-agent' ? 'Fusion MT5' : 'TG'),
    });
    try {
      const sent = await this.telegram.sendPlainMessage(chatId, text);
      if (!sent) {
        this.logger.warn(`TG auto-trade failure Telegram not delivered (chat ${chatId.slice(-6)}).`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`TG auto-trade failure Telegram send failed: ${msg.slice(0, 160)}`);
    }
  }

  private async resolveLogChatId(ownerId: string): Promise<string | undefined> {
    const oid = new Types.ObjectId(ownerId);
    const link = await this.links.findOne({ ownerId: oid }).select('forwardMessagesToChatId').lean().exec();
    const forward = link?.forwardMessagesToChatId?.trim();
    if (forward) {
      const resolved = this.telegram.resolveChatId(forward);
      if (resolved) return resolved;
    }

    const settings = await this.alertSettings.findOne({ ownerId }).select('telegramChatId').lean().exec();
    const fusionChat = settings?.telegramChatId?.trim();
    if (fusionChat) {
      const resolved = this.telegram.resolveChatId(fusionChat);
      if (resolved) return resolved;
    }

    const fallback = this.telegram.resolveChatId();
    return fallback || undefined;
  }

  private rememberDedup(key: string): boolean {
    const now = Date.now();
    const prev = this.sentDedup.get(key);
    if (prev !== undefined && now - prev < DEDUP_TTL_MS) return false;
    this.sentDedup.set(key, now);
    if (this.sentDedup.size > 500) {
      for (const [k, at] of this.sentDedup) {
        if (now - at > DEDUP_TTL_MS) this.sentDedup.delete(k);
      }
    }
    return true;
  }
}