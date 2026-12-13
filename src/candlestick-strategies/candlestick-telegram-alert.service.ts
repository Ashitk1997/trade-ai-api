import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { telegramBotCanonicalChatId } from '../telegram-group-signals/telegram-chat-id.util';
import { CandlestickSignalRecord } from './schemas/candlestick-signal.schema';
import { formatCandlestickAlert } from './candlestick-telegram.util';
import { telegramFetch } from '../telegram-group-signals/telegram-http.util';

@Injectable()
export class CandlestickTelegramAlertService {
  private readonly logger = new Logger(CandlestickTelegramAlertService.name);

  constructor(private readonly config: ConfigService) {}

  private botToken(): string {
    return (this.config.get<string>('TELEGRAM_BOT_TOKEN') ?? '').trim();
  }

  private defaultChatId(): string {
    return (this.config.get<string>('TELEGRAM_CHAT_ID') ?? '').trim();
  }

  resolveChatId(override?: string): string {
    const def = this.defaultChatId();
    const raw = (override ?? '').trim();
    if (!raw) return telegramBotCanonicalChatId(def, def);
    return telegramBotCanonicalChatId(raw, def);
  }

  async sendAlert(
    signal: CandlestickSignalRecord,
    chatId: string,
    event: Parameters<typeof formatCandlestickAlert>[1],
    dedupeKey: string,
    notificationFlags: Record<string, boolean>,
  ): Promise<{ ok: boolean; messageId?: number }> {
    const flagKey = `tg:${event}:${dedupeKey}`;
    if (notificationFlags[flagKey]) return { ok: true };

    const token = this.botToken();
    const target = this.resolveChatId(chatId);
    if (!token || !target) {
      this.logger.warn('Telegram not configured for candlestick alert');
      return { ok: false };
    }

    const text = formatCandlestickAlert(signal, event);
    try {
      const res = await telegramFetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: target, text }),
        },
        'candlestick sendMessage',
      );
      if (!res) return { ok: false };
      const body = (await res.json()) as { ok?: boolean; result?: { message_id?: number } };
      if (!body.ok) {
        this.logger.warn(`Telegram send failed: ${JSON.stringify(body)}`);
        return { ok: false };
      }
      notificationFlags[flagKey] = true;
      return { ok: true, messageId: body.result?.message_id };
    } catch (err) {
      this.logger.error(`Telegram error: ${String(err)}`);
      return { ok: false };
    }
  }
}