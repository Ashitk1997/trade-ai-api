import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { telegramBotCanonicalChatId } from '../../telegram-group-signals/telegram-chat-id.util';
import { telegramFetch } from '../../telegram-group-signals/telegram-http.util';

/** Sends a Telegram message (HTML, see alert-messages.ts) with the server's bot (TELEGRAM_BOT_TOKEN). */
@Injectable()
export class AlertSender {
  private readonly logger = new Logger(AlertSender.name);

  constructor(private readonly config: ConfigService) {}

  configured(): boolean {
    return this.token().length > 0;
  }

  private token(): string {
    return (this.config.get<string>('TELEGRAM_BOT_TOKEN') ?? '').trim();
  }

  /** Sends a PNG with a caption (HTML). False when it could not be sent; the reason is logged, never the token. */
  async sendPhoto(chatId: string, png: Buffer, caption: string, filename: string): Promise<boolean> {
    const token = this.token();
    const target = telegramBotCanonicalChatId(chatId);
    if (!token || !target) return false;
    const form = new FormData();
    form.append('chat_id', target);
    form.append('caption', caption.slice(0, 1024));
    form.append('parse_mode', 'HTML');
    form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), filename);
    try {
      const response = await telegramFetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: 'POST', body: form }, 'India daily report', 60_000);
      if (!response) return false;
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string };
      if (!body.ok) this.logger.warn(`Telegram refused an India report: ${body.description ?? response.status}`);
      return Boolean(body.ok);
    } catch (error) {
      this.logger.warn(`Telegram error: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Sends a file (a PDF report) with a caption (HTML). False when it could not be sent. */
  async sendDocument(chatId: string, file: Buffer, filename: string, mimeType: string, caption = ''): Promise<boolean> {
    const token = this.token();
    const target = telegramBotCanonicalChatId(chatId);
    if (!token || !target) return false;
    const form = new FormData();
    form.append('chat_id', target);
    if (caption) {
      form.append('caption', caption.slice(0, 1024));
      form.append('parse_mode', 'HTML');
    }
    form.append('document', new Blob([new Uint8Array(file)], { type: mimeType }), filename);
    try {
      const response = await telegramFetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form }, 'India positions report', 120_000);
      if (!response) return false;
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string };
      if (!body.ok) this.logger.warn(`Telegram refused a report file: ${body.description ?? response.status}`);
      return Boolean(body.ok);
    } catch (error) {
      this.logger.warn(`Telegram error: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** False when it could not be sent; the reason is logged, never the token. */
  async send(chatId: string, text: string): Promise<boolean> {
    return (await this.post(chatId, text)) !== null;
  }

  /**
   * Sends a message, as a reply when `replyTo` is given (still sent when that message was deleted). The new message's
   * id, or null when it could not be sent.
   */
  async post(chatId: string, text: string, replyTo?: number): Promise<number | null> {
    const token = this.token();
    const target = telegramBotCanonicalChatId(chatId);
    if (!token || !target) return null;
    try {
      const response = await telegramFetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: target, text, parse_mode: 'HTML', disable_web_page_preview: true,
            ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
          }),
        },
        'India strategy alert',
      );
      if (!response) return null;
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: { message_id?: number } };
      if (!body.ok) {
        this.logger.warn(`Telegram refused an India alert: ${body.description ?? response.status}`);
        return null;
      }
      return body.result?.message_id ?? 0;
    } catch (error) {
      this.logger.warn(`Telegram error: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }
}
