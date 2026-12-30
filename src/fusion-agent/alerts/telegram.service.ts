import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { formatPriceString } from '../../candlestick-strategies/core/pip-calculation.util';
import { telegramFetch } from '../../telegram-group-signals/telegram-http.util';
import { telegramBotCanonicalChatId } from '../../telegram-group-signals/telegram-chat-id.util';
import { SymbolFusionResult } from '../sentiment/fusion.service';
import { formatMarketBiasTelegram, formatScalpTradeMessage } from './telegram-format';
import type { MarketBiasSummary } from '../sentiment/market-bias.util';

@Injectable()
export class TelegramService {
  private readonly logger = new Logger(TelegramService.name);

  constructor(private readonly config: ConfigService) {}

  get configured(): boolean {
    return Boolean(this.config.get('TELEGRAM_BOT_TOKEN'));
  }

  resolveChatId(override?: string): string {
    const def = (this.config.get<string>('TELEGRAM_CHAT_ID') ?? '').trim();
    const raw = (override ?? '').trim();
    if (!raw) return telegramBotCanonicalChatId(def, def);
    return telegramBotCanonicalChatId(raw, def);
  }

  private deliveryChatId(override?: string): string | null {
    if (!this.configured) return null;
    const id = this.resolveChatId(override);
    return id || null;
  }

  async sendAlert(
    result: SymbolFusionResult,
    marketPulse?: string,
    marketBias?: MarketBiasSummary,
    chatIdOverride?: string,
  ): Promise<number | null> {
    const chatId = this.deliveryChatId(chatIdOverride);
    if (!chatId) return null;
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const text = formatScalpTradeMessage(result, marketPulse, marketBias);
    try {
      const res = await telegramFetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text }),
        },
        'fusion sendAlert',
      );
      if (!res) return null;
      const data = (await res.json()) as { result?: { message_id?: number } };
      const id = data.result?.message_id;
      return typeof id === 'number' ? id : null;
    } catch (e) {
      this.logger.warn(`Telegram send failed: ${(e as Error).message}`);
      return null;
    }
  }

  async sendMarketBias(bias: MarketBiasSummary, chatIdOverride?: string): Promise<boolean> {
    const chatId = this.deliveryChatId(chatIdOverride);
    if (!chatId) return false;
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const text = formatMarketBiasTelegram(bias);
    try {
      const res = await telegramFetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text }),
        },
        'fusion market bias',
      );
      return Boolean(res?.ok);
    } catch (e) {
      this.logger.warn(`Telegram market bias failed: ${(e as Error).message}`);
      return false;
    }
  }

  async replyAlertOutcome(input: {
    symbol: string;
    decision: string;
    kind: 'SL' | 'TP1' | 'TP2' | 'TP3';
    level?: number;
    priceNow: number;
    replyToMessageId: number;
    chatIdOverride?: string;
    /** SL trail: TP1 moved the SL here (the entry). */
    slMovedTo?: number;
    /** SL trail: this SL is the one at the entry. */
    slAtEntry?: boolean;
  }): Promise<boolean> {
    const chatId = this.deliveryChatId(input.chatIdOverride);
    if (!chatId) return false;
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const levelTxt =
      input.level != null && Number.isFinite(input.level)
        ? formatPriceString(input.symbol, input.level)
        : '—';
    const nowTxt = formatPriceString(input.symbol, input.priceNow);
    const kindLabel =
      input.kind === 'SL' ? (input.slAtEntry ? '🔒 SL at entry' : '🛑 SL') : input.kind === 'TP1' ? '✅ TP①' : input.kind === 'TP2' ? '✅ TP②' : '✅ TP③';
    const moved = input.slMovedTo == null ? '' : `\n🔒 SL moved to entry ${formatPriceString(input.symbol, input.slMovedTo)}`;
    const text = `${kindLabel} · ${input.symbol} ${input.decision}\n${levelTxt} · now ${nowTxt}${moved}`;
    try {
      const res = await telegramFetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text,
            reply_to_message_id: input.replyToMessageId,
          }),
        },
        'fusion TP/SL reply',
      );
      return Boolean(res?.ok);
    } catch (e) {
      this.logger.warn(`Telegram reply failed: ${(e as Error).message}`);
      return false;
    }
  }

  async sendPhotoPng(buffer: Buffer, caption?: string, chatIdOverride?: string): Promise<number | null> {
    const chatId = this.deliveryChatId(chatIdOverride);
    if (!chatId) return null;
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const FormData = (await import('form-data')).default;
    const form = new FormData();
    form.append('chat_id', chatId);
    if (caption) form.append('caption', caption.slice(0, 1024));
    form.append('photo', buffer, { filename: 'daily-alerts.png', contentType: 'image/png' });
    try {
      const res = await axios.post(`https://api.telegram.org/bot${token}/sendPhoto`, form, {
        headers: form.getHeaders(),
      });
      const id = res.data?.result?.message_id;
      return typeof id === 'number' ? id : null;
    } catch (e) {
      this.logger.warn(`Telegram photo failed: ${(e as Error).message}`);
      return null;
    }
  }

  async sendCalendarPreAlert(
    ev: {
      title: string;
      country: string;
      impact: string;
      eventAt: Date;
      forecast?: string;
      previous?: string;
      symbols: string[];
      minutesUntil: number;
    },
    chatIdOverride?: string,
  ): Promise<boolean> {
    const chatId = this.deliveryChatId(chatIdOverride);
    if (!chatId) return false;
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const when = new Date(ev.eventAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    const lines = [
      `📅 CALENDAR — ${ev.impact} (${ev.country})`,
      `⏱ ${ev.minutesUntil} min मध्ये event (${when} IST)`,
      ev.title,
      ev.forecast ? `Forecast: ${ev.forecast}` : '',
      ev.previous ? `Previous: ${ev.previous}` : '',
      `Watch: ${ev.symbols.join(', ')}`,
      'Volatility वाढू शकते — caution.',
    ].filter(Boolean);
    try {
      await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
        chat_id: chatId,
        text: lines.join('\n').slice(0, 4000),
      });
      return true;
    } catch (e) {
      this.logger.warn(`Telegram calendar failed: ${(e as Error).message}`);
      return false;
    }
  }

  async sendNewsAlert(
    article: {
      title: string;
      source?: string;
      url?: string;
      impact: string;
      impactScore: number;
      symbols: string[];
      impactNoteMr?: string;
      impactNoteEn?: string;
      minutesAgo?: number;
    },
    chatIdOverride?: string,
  ): Promise<boolean> {
    const chatId = this.deliveryChatId(chatIdOverride);
    if (!chatId) return false;
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const lines = [
      `📰 NEWS — ${article.impact.toUpperCase()} (${article.impactScore}/100)`,
      `Symbols: ${article.symbols?.join(', ') || 'XAUUSD, BTCUSD'}`,
      article.minutesAgo != null ? `Published ~${article.minutesAgo} min ago` : '',
      article.title,
      article.source ? `Source: ${article.source}` : '',
      article.impactNoteMr || article.impactNoteEn || '',
      article.url ? article.url : '',
    ].filter(Boolean);
    try {
      await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
        chat_id: chatId,
        text: lines.join('\n').slice(0, 4000),
        disable_web_page_preview: false,
      });
      return true;
    } catch (e) {
      this.logger.warn(`Telegram news failed: ${(e as Error).message}`);
      return false;
    }
  }

  async sendIntelCaution(
    guide: {
      symbol: string;
      directionLean: string;
      tradeMode: string;
      eventRisk: string;
      avgNewsSentiment: number;
      priceLabel?: string;
      rangeLowLabel?: string;
      rangeHighLabel?: string;
      stretchLowLabel?: string;
      stretchHighLabel?: string;
      atrLabel?: string;
      label_mr: string;
      label_en: string;
      nearestHighEvent?: { title: string; minutesUntil: number };
    },
    chatIdOverride?: string,
  ): Promise<boolean> {
    const chatId = this.deliveryChatId(chatIdOverride);
    if (!chatId) return false;
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const mode =
      guide.tradeMode === 'wait' ? 'WAIT ⚠️' : guide.eventRisk === 'elevated' ? 'सावध' : 'मार्गदर्शन';
    const stretch =
      guide.directionLean === 'SELL'
        ? guide.stretchLowLabel
        : guide.directionLean === 'BUY'
          ? guide.stretchHighLabel
          : undefined;
    const lines = [
      `🧭 INTEL — दिशा & range · ${guide.symbol}`,
      `Mode: ${mode} · Risk: ${guide.eventRisk.toUpperCase()}`,
      `Lean: ${guide.directionLean} · Sentiment ${guide.avgNewsSentiment.toFixed(0)}`,
      guide.priceLabel ? `Spot: ${guide.priceLabel}` : '',
      guide.rangeLowLabel && guide.rangeHighLabel
        ? `Watch range: ${guide.rangeLowLabel} – ${guide.rangeHighLabel}`
        : '',
      stretch ? `Stretch (${guide.directionLean}): ${stretch}` : '',
      guide.atrLabel ? `ATR 15m: ${guide.atrLabel}` : '',
      guide.nearestHighEvent
        ? `Next high: ${guide.nearestHighEvent.title} (${guide.nearestHighEvent.minutesUntil}m)`
        : '',
      guide.label_mr || guide.label_en,
    ].filter(Boolean);
    try {
      await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
        chat_id: chatId,
        text: lines.join('\n').slice(0, 4000),
      });
      return true;
    } catch (e) {
      this.logger.warn(`Telegram intel caution failed: ${(e as Error).message}`);
      return false;
    }
  }
}