import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LiveSignalEvaluation, StrategyId } from '../strategies/strategy.types';
import { telegramAlertsSupported } from './telegram-support.util';
import {
  formatTelegramGoldScalpAlert,
  formatTelegramGoldTargetHitReply,
  formatTelegramSignalAlert,
  formatTelegramTargetHitReply,
} from './telegram-alert.format';
import {
  telegramAlertShowDisclaimer,
  telegramAlertStrategyLabel,
  telegramGoldAlertRich,
} from './telegram-alert-env.util';
import { telegramBotCanonicalChatId } from '../telegram-group-signals/telegram-chat-id.util';
import type { BotRelayMessage } from '../telegram-group-signals/telegram-bot-relay.util';
import { PushVoiceService } from '../notifications/push-voice.service';
import {
  buildForexGoldVoiceSpeech,
  buildForexTargetHitVoiceSpeech,
} from '../notifications/push-voice-alert.script';
import { telegramAlertVoiceSpeech } from './telegram-voice-alert.util';
import { telegramFetch } from '../telegram-group-signals/telegram-http.util';

export type TelegramAlertThread = {
  key: string;
  messageId: number;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  ticket?: number;
  tp1Notified?: boolean;
  tp2Notified?: boolean;
  tp3Notified?: boolean;
  slNotified?: boolean;
  closed?: boolean;
  /** When the parent alert was sent (ms). Used to ignore stale ticks right after entry. */
  openedAt?: number;
};

@Injectable()
export class TelegramAlertService {
  private readonly logger = new Logger(TelegramAlertService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly pushVoice: PushVoiceService,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.botToken() && this.defaultChatId());
  }

  hasBotToken(): boolean {
    return Boolean(this.botToken());
  }

  supportsStrategy(strategyId: StrategyId): boolean {
    return telegramAlertsSupported(strategyId);
  }

  defaultChatId(): string {
    return (this.config.get<string>('TELEGRAM_CHAT_ID') ?? '').trim();
  }

  resolveChatId(override?: string): string {
    const def = this.defaultChatId();
    const raw = (override ?? '').trim();
    if (!raw) return telegramBotCanonicalChatId(def, def);
    return telegramBotCanonicalChatId(raw, def);
  }

  async notifySignal(input: {
    chatId: string;
    strategyId: StrategyId;
    symbol: string;
    evaluation: LiveSignalEvaluation;
    alertOnly?: boolean;
  }): Promise<{ messageId: number; thread: TelegramAlertThread } | undefined> {
    if (!this.hasBotToken()) return undefined;
    const chatId = input.chatId.trim();
    if (!chatId) return undefined;
    const { evaluation } = input;
    if (evaluation.signal !== 'BUY' && evaluation.signal !== 'SELL') return undefined;
    if (
      evaluation.entryPrice === undefined
      || evaluation.stopLoss === undefined
      || (!evaluation.takeProfit1 && !evaluation.takeProfit)
    ) {
      return undefined;
    }
    const tp3 = evaluation.takeProfit3 ?? evaluation.takeProfit ?? evaluation.takeProfit2!;
    const tp2 = evaluation.takeProfit2 ?? evaluation.takeProfit ?? tp3;
    const tp1 = evaluation.takeProfit1 ?? tp2;
    const key =
      evaluation.alertKey
      ?? `${input.strategyId}:${evaluation.signal}:${evaluation.entryPrice}:${evaluation.stopLoss}`;
    const strategyLabel = telegramAlertStrategyLabel(this.config, input.strategyId);
    const useRichAlert = telegramGoldAlertRich(this.config);
    const text = useRichAlert
      ? formatTelegramGoldScalpAlert({
        symbol: input.symbol,
        side: evaluation.signal,
        entry: evaluation.entryPrice,
        stopLoss: evaluation.stopLoss,
        tp1,
        tp2,
        tp3,
        setupNote: evaluation.note,
        skipSetupLine: Boolean(evaluation.alertKey?.startsWith('TEST:')),
        strategyLabel,
        goldH4Default:
          input.strategyId === 'GOLD_SCALP'
          || input.strategyId === 'GOLD_SCALP_2H4'
          || input.strategyId === 'GOLD_SCALP_SWEEP'
          || input.strategyId === 'GOLD_SCALP_H1',
        alertOnly: input.alertOnly ?? false,
        showDisclaimer: telegramAlertShowDisclaimer(this.config),
      })
      : formatTelegramSignalAlert({
        strategyId: input.strategyId,
        symbol: input.symbol,
        side: evaluation.signal,
        entry: evaluation.entryPrice,
        stopLoss: evaluation.stopLoss,
        tp1,
        tp2,
        tp3,
        strategyLabel,
      });
    const voiceSpeech = buildForexGoldVoiceSpeech({
      symbol: input.symbol,
      side: evaluation.signal,
      entry: evaluation.entryPrice,
      stopLoss: evaluation.stopLoss,
      tp1,
      tp2,
      tp3,
      setupNote: evaluation.note,
    });
    const messageId = await this.sendMessage(chatId, text, undefined, 'HTML', voiceSpeech);
    if (!messageId) return undefined;
    return {
      messageId,
      thread: {
        key,
        messageId,
        side: evaluation.signal,
        entry: evaluation.entryPrice,
        stopLoss: evaluation.stopLoss,
        tp1,
        tp2,
        tp3,
        tp1Notified: false,
        tp2Notified: false,
        tp3Notified: false,
        slNotified: false,
        closed: false,
        openedAt: Date.now(),
      },
    };
  }

  async notifyTargetHit(
    chatId: string,
    thread: TelegramAlertThread,
    label: string,
    price: number,
    symbol = 'XAUUSD',
  ): Promise<void> {
    if (!this.isConfigured() || thread.closed) return;
    const id = chatId.trim();
    if (!id) return;
    const strategyKey = (thread.key.split(':')[0] ?? '') as StrategyId;
    const useRichAlert = telegramGoldAlertRich(this.config);
    const text = useRichAlert
      ? formatTelegramGoldTargetHitReply({
        label,
        side: thread.side,
        symbol,
        price,
        entry: thread.entry,
        tp1: thread.tp1,
        tp2: thread.tp2,
        tp3: thread.tp3,
        strategyLabel: strategyKey
          ? telegramAlertStrategyLabel(this.config, strategyKey)
          : undefined,
      })
      : formatTelegramTargetHitReply({
        label,
        side: thread.side,
        strategyKey,
        symbol,
        price,
        strategyLabel: strategyKey ? telegramAlertStrategyLabel(this.config, strategyKey) : undefined,
      });
    const voiceSpeech = buildForexTargetHitVoiceSpeech({
      label,
      side: thread.side,
      symbol,
      price,
    });
    await this.sendMessage(id, text, thread.messageId, 'HTML', voiceSpeech);
  }

  evaluateThreadHits(
    thread: TelegramAlertThread,
    bid: number,
    ask: number,
  ): Array<'TP1' | 'TP2' | 'TP3' | 'SL'> {
    if (thread.closed) return [];
    const mark = thread.side === 'BUY' ? bid : ask;
    const hits: Array<'TP1' | 'TP2' | 'TP3' | 'SL'> = [];
    const touch = (level: number, dir: 'above' | 'below') =>
      dir === 'above' ? mark >= level : mark <= level;
    if (!thread.tp3Notified && touch(thread.tp3, thread.side === 'BUY' ? 'above' : 'below')) hits.push('TP3');
    if (!thread.tp2Notified && touch(thread.tp2, thread.side === 'BUY' ? 'above' : 'below')) hits.push('TP2');
    if (!thread.tp1Notified && touch(thread.tp1, thread.side === 'BUY' ? 'above' : 'below')) hits.push('TP1');
    if (!thread.slNotified && touch(thread.stopLoss, thread.side === 'BUY' ? 'below' : 'above')) hits.push('SL');
    return hits;
  }

  markThreadNotified(thread: TelegramAlertThread, hit: 'TP1' | 'TP2' | 'TP3' | 'SL'): TelegramAlertThread {
    const next = { ...thread };
    if (hit === 'TP1') next.tp1Notified = true;
    if (hit === 'TP2') next.tp2Notified = true;
    if (hit === 'TP3') {
      next.tp3Notified = true;
      next.closed = true;
    }
    if (hit === 'SL') {
      next.slNotified = true;
      next.closed = true;
    }
    return next;
  }

  private botToken(): string {
    return (this.config.get<string>('TELEGRAM_BOT_TOKEN') ?? '').trim();
  }

  private telegramVoiceAlertsEnabled(): boolean {
    const flag = this.config.get<string>('TELEGRAM_VOICE_ALERTS');
    if (flag === 'false' || flag === '0') return false;
    return this.pushVoice.enabled;
  }

  private queueTelegramVoiceNote(
    chatId: string,
    htmlOrText: string,
    replyToMessageId?: number,
    voiceSpeech?: string,
  ): void {
    if (!this.telegramVoiceAlertsEnabled()) return;
    const speech = voiceSpeech?.trim() || telegramAlertVoiceSpeech(htmlOrText);
    if (speech.length < 12) return;
    void this.sendVoiceNote(chatId, speech, replyToMessageId);
  }

  /** Voice note + MP3 of plain text, e.g. for relayed source-group messages. */
  sendVoiceForText(chatId: string, text: string): void {
    this.queueTelegramVoiceNote(chatId, text);
  }

  private async sendVoiceNote(
    chatId: string,
    speech: string,
    replyToMessageId?: number,
  ): Promise<void> {
    const token = this.botToken();
    if (!token) return;
    const mp3 = await this.pushVoice.synthesizeMp3Buffer(speech);
    if (mp3?.length) {
      await this.postVoiceFile(token, chatId, 'sendAudio', mp3, replyToMessageId);
      return;
    }
    const ogg = await this.pushVoice.synthesizeVoiceOgg(speech);
    if (ogg?.length) await this.postVoiceFile(token, chatId, 'sendVoice', ogg, replyToMessageId);
  }

  private async postVoiceFile(
    token: string,
    chatId: string,
    method: 'sendVoice' | 'sendAudio',
    bytes: Buffer,
    replyToMessageId?: number,
  ): Promise<void> {
    const useVoice = method === 'sendVoice';
    const url = new URL(`https://api.telegram.org/bot${token}/${method}`);
    try {
      const form = new FormData();
      form.append('chat_id', chatId);
      if (useVoice) {
        form.append('voice', new Blob([new Uint8Array(bytes)], { type: 'audio/ogg' }), 'alert.ogg');
      } else {
        form.append('audio', new Blob([new Uint8Array(bytes)], { type: 'audio/mpeg' }), 'alert.mp3');
        form.append('title', 'Trade Nexus alert');
      }
      if (replyToMessageId) form.append('reply_to_message_id', String(replyToMessageId));
      const response = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(45_000) });
      const payload = (await response.json()) as { ok?: boolean; description?: string };
      if (!response.ok || !payload.ok) {
        this.logger.warn(
          `Telegram ${useVoice ? 'sendVoice' : 'sendAudio'} failed: ${payload.description ?? `HTTP ${response.status}`}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Telegram voice send error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async sendPlainMessage(chatId: string, text: string, parseMode?: 'HTML'): Promise<boolean> {
    return (await this.sendMessage(chatId.trim(), text, undefined, parseMode)) !== undefined;
  }

  async sendRelayedMessage(chatId: string, message: BotRelayMessage): Promise<void> {
    const token = this.botToken();
    if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not configured.');

    const method = message.media?.method ?? 'sendMessage';
    const headers: Record<string, string> = {};
    let body: string | FormData;
    if (message.media) {
      const { media } = message;
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append(media.field, new Blob([new Uint8Array(media.bytes)], { type: media.mimeType }), media.filename);
      if (message.text) form.append('caption', message.text);
      if (message.entities.length) form.append('caption_entities', JSON.stringify(message.entities));
      if (media.spoiler) {
        if (!['sendPhoto', 'sendVideo', 'sendAnimation'].includes(method)) {
          throw new Error('Telegram bot cannot preserve the spoiler for this media type.');
        }
        form.append('has_spoiler', 'true');
      }
      body = form;
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({ chat_id: chatId, text: message.text, entities: message.entities });
    }

    let response: Response;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(message.media ? 60_000 : 15_000),
      });
    } catch {
      throw new Error('Telegram Bot API could not be reached while sending the message.');
    }

    const payload = (await response.json()) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number };
    };
    if (!response.ok || !payload.ok || !payload.result?.message_id) {
      const description = (payload.description || `HTTP ${response.status}`).split(token).join('[redacted]');
      throw new Error(`Telegram ${method} failed: ${description}`);
    }
  }

  async sendDailyReportPhoto(chatId: string, png: Buffer, caption: string): Promise<boolean> {
    const token = this.botToken();
    if (!token) return false;
    const id = chatId.trim();
    if (!id) return false;
    const url = new URL(`https://api.telegram.org/bot${token}/sendPhoto`);
    try {
      const form = new FormData();
      form.append('chat_id', id);
      form.append('caption', caption.slice(0, 900));
      form.append('parse_mode', 'HTML');
      form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'daily-report.png');
      const response = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
      const payload = (await response.json()) as { ok?: boolean };
      if (!response.ok || !payload.ok) {
        this.logger.warn(`Telegram sendPhoto failed HTTP ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      this.logger.warn(`Telegram sendPhoto error: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  private async sendMessage(
    chatId: string,
    text: string,
    replyToMessageId?: number,
    parseMode?: 'HTML',
    voiceSpeech?: string,
  ): Promise<number | undefined> {
    const token = this.botToken();
    if (!token) return undefined;
    const url = new URL(`https://api.telegram.org/bot${token}/sendMessage`);
    try {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        text: text.slice(0, 3900),
        disable_web_page_preview: true,
      };
      if (parseMode) body.parse_mode = parseMode;
      if (replyToMessageId) body.reply_to_message_id = replyToMessageId;
      const response = await telegramFetch(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        'sendMessage',
        20_000,
      );
      if (!response) return undefined;
      const payload = (await response.json()) as {
        ok?: boolean;
        result?: { message_id?: number };
        description?: string;
      };
      if (!response.ok || !payload.ok) {
        const detail = payload.description ?? `HTTP ${response.status}`;
        this.logger.warn(`Telegram send failed: ${detail}`);
        return undefined;
      }
      const messageId = payload.result?.message_id;
      if (messageId) {
        const voiceReplyTo = replyToMessageId ?? messageId;
        this.queueTelegramVoiceNote(chatId, text, voiceReplyTo, voiceSpeech);
      }
      return messageId;
    } catch (error) {
      this.logger.warn(`Telegram send error: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }
}
