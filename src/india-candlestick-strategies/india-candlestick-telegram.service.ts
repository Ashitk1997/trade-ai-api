import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { telegramBotCanonicalChatId } from '../telegram-group-signals/telegram-chat-id.util';
import {
  formatIndiaCandlestickTelegram,
  IndiaTelegramFormatOptions,
} from './india-telegram-format.util';
import { IndiaCandlestickSignalRecord } from './schemas/india-candlestick-signal.schema';
import { telegramFetch } from '../telegram-group-signals/telegram-http.util';

@Injectable()
export class IndiaCandlestickTelegramService {
  private readonly logger = new Logger(IndiaCandlestickTelegramService.name);

  constructor(private readonly config: ConfigService) {}

  async sendAlert(
    signal: IndiaCandlestickSignalRecord,
    chatId: string,
    event: Parameters<typeof formatIndiaCandlestickTelegram>[1],
    dedupeKey: string,
    notificationFlags: Record<string, boolean>,
    formatOpts?: IndiaTelegramFormatOptions,
  ): Promise<{ ok: boolean }> {
    const flagKey = `tg:in:${event}:${dedupeKey}`;
    if (notificationFlags[flagKey]) return { ok: true };

    const token = (this.config.get<string>('TELEGRAM_BOT_TOKEN') ?? '').trim();
    const def = (this.config.get<string>('TELEGRAM_CHAT_ID') ?? '').trim();
    const target = telegramBotCanonicalChatId(chatId.trim(), def);
    if (!token || !target) {
      this.logger.warn('Telegram not configured for India candlestick alert');
      return { ok: false };
    }

    const text = formatIndiaCandlestickTelegram(signal, event, formatOpts);
    try {
      const res = await telegramFetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: target, text }),
        },
        'India candlestick sendMessage',
      );
      if (!res) return { ok: false };
      const body = (await res.json()) as { ok?: boolean };
      if (!body.ok) return { ok: false };
      notificationFlags[flagKey] = true;
      return { ok: true };
    } catch (err) {
      this.logger.error(`India Telegram error: ${String(err)}`);
      return { ok: false };
    }
  }
}