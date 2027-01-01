import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { telegramBotCanonicalChatId } from '../../telegram-group-signals/telegram-chat-id.util';
import { telegramFetch } from '../../telegram-group-signals/telegram-http.util';

/** Sends a Telegram message (HTML, see alert-messages.ts) with the server's bot (TELEGRAM_BOT_TOKEN). */
@Injectable()
export class AlertSender {
  private readonly logger = new Logger(AlertSender.name);

  /** Groups that Telegram gave a new ID (a basic group that became a supergroup): old ID → new ID. */
  private readonly moved = new Map<string, string>();

  constructor(private readonly config: ConfigService) {}

  configured(): boolean {
    return this.token().length > 0;
  }

  private token(): string {
    return (this.config.get<string>('TELEGRAM_BOT_TOKEN') ?? '').trim();
  }

  /**
   * One Bot API call to `chat`. A group that became a supergroup refuses its old ID and names the new one: the message
   * then goes there, so a saved old ID keeps working.
   */
  private async call(
    method: string, chat: string, init: (chatId: string) => RequestInit, label: string, timeoutMs?: number,
  ): Promise<{ ok: boolean; messageId?: number; reason?: string }> {
    const url = `https://api.telegram.org/bot${this.token()}/${method}`;
    for (let attempt = 0; ; attempt += 1) {
      const response = await telegramFetch(url, init(this.moved.get(chat) ?? chat), label, timeoutMs);
      if (!response) return { ok: false };
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean; description?: string; result?: { message_id?: number }; parameters?: { migrate_to_chat_id?: number | string };
      };
      if (body.ok) return { ok: true, messageId: body.result?.message_id };
      const next = body.parameters?.migrate_to_chat_id;
      if (next === undefined || attempt > 0) return { ok: false, reason: body.description ?? String(response.status) };
      this.moved.set(chat, String(next));
      this.logger.warn(`Telegram group ${chat} has the new ID ${next}. Save it in the settings.`);
    }
  }

  /** Sends a PNG with a caption (HTML). False when it could not be sent; the reason is logged, never the token. */
  async sendPhoto(chatId: string, png: Buffer, caption: string, filename: string): Promise<boolean> {
    const token = this.token();
    const target = telegramBotCanonicalChatId(chatId);
    if (!token || !target) return false;
    const init = (id: string): RequestInit => {
      const form = new FormData();
      form.append('chat_id', id);
      form.append('caption', caption.slice(0, 1024));
      form.append('parse_mode', 'HTML');
      form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), filename);
      return { method: 'POST', body: form };
    };
    try {
      const sent = await this.call('sendPhoto', target, init, 'India daily report', 60_000);
      if (sent.reason) this.logger.warn(`Telegram refused an India report: ${sent.reason}`);
      return sent.ok;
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
    const init = (id: string): RequestInit => {
      const form = new FormData();
      form.append('chat_id', id);
      if (caption) {
        form.append('caption', caption.slice(0, 1024));
        form.append('parse_mode', 'HTML');
      }
      form.append('document', new Blob([new Uint8Array(file)], { type: mimeType }), filename);
      return { method: 'POST', body: form };
    };
    try {
      const sent = await this.call('sendDocument', target, init, 'India positions report', 120_000);
      if (sent.reason) this.logger.warn(`Telegram refused a report file: ${sent.reason}`);
      return sent.ok;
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
      const sent = await this.call('sendMessage', target, (id) => ({
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: id, text, parse_mode: 'HTML', disable_web_page_preview: true,
          ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
        }),
      }), 'India strategy alert');
      if (sent.reason) this.logger.warn(`Telegram refused an India alert: ${sent.reason}`);
      return sent.ok ? sent.messageId ?? 0 : null;
    } catch (error) {
      this.logger.warn(`Telegram error: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }
}
