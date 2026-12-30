import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NewsService } from './news.service';
import { CalendarService } from './calendar.service';
import { MarketDataService } from '../market-data/market-data.service';
import { TelegramService } from '../alerts/telegram.service';
import { SettingsService, type IntelCautionTelegramRecipient } from '../settings/settings.service';
import { defaultSymbols } from '../common/config.helpers';
import { atr } from '../common/indicators';
import { formatPriceString } from '../../candlestick-strategies/core/pip-calculation.util';
import {
  buildIntelCautionCopy,
  computeIntelCautionBands,
  directionLeanFromSentiment,
  eventRiskFromCalendar,
  tradeCautionMode,
  weightedNewsSentiment,
  type CalendarEventLite,
  type DirectionLean,
  type EventRiskLevel,
  type TradeCautionMode,
} from './intel-caution.util';

export interface IntelCautionResult {
  symbol: string;
  evaluatedAt: string;
  price?: number;
  priceLabel?: string;
  atr15m?: number;
  atrLabel?: string;
  directionLean: DirectionLean;
  avgNewsSentiment: number;
  eventRisk: EventRiskLevel;
  tradeMode: TradeCautionMode;
  rangeLow?: number;
  rangeHigh?: number;
  stretchLow?: number;
  stretchHigh?: number;
  rangeLowLabel?: string;
  rangeHighLabel?: string;
  stretchLowLabel?: string;
  stretchHighLabel?: string;
  nearestHighEvent?: { title: string; minutesUntil: number; impact: string };
  upcomingForSymbol: { title: string; impact: string; minutesUntil: number; eventAt: string }[];
  label_en: string;
  label_mr: string;
  label_hi: string;
  candlesMissing?: boolean;
}

@Injectable()
export class IntelCautionService {
  private readonly logger = new Logger(IntelCautionService.name);
  /** ownerId -> last scheduler tick ms */
  private readonly ownerIntervalAt = new Map<string, number>();
  /** ownerId:chat:dedupe -> last sent ms */
  private readonly telegramSentAt = new Map<string, number>();

  constructor(
    private readonly news: NewsService,
    private readonly calendar: CalendarService,
    private readonly market: MarketDataService,
    private readonly telegram: TelegramService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  private telegramGloballyAvailable(): boolean {
    if (this.config.get('FUSION_AGENT_NEWS_ALERTS') === 'false') return false;
    return this.telegram.configured;
  }

  private shouldTelegramBroadcast(result: IntelCautionResult): boolean {
    if (result.eventRisk !== 'normal') return true;
    if (result.tradeMode === 'wait') return true;
    return Math.abs(result.avgNewsSentiment) >= 12;
  }

  private telegramDedupeKey(result: IntelCautionResult): string {
    const ev = result.nearestHighEvent?.minutesUntil ?? 9999;
    const bucket = Math.round(ev / 10);
    return `${result.symbol}:${result.eventRisk}:${result.directionLean}:${result.tradeMode}:${bucket}`;
  }

  private async sendGuideToChat(
    recipient: IntelCautionTelegramRecipient,
    result: IntelCautionResult,
    now: number,
    force: boolean,
  ): Promise<'sent' | 'skipped' | 'failed'> {
    const dedupe = this.telegramDedupeKey(result);
    // By group, not account: accounts that share one get the guide once.
    const key = `${recipient.chatId}:${dedupe}`;
    const cooldownMs = recipient.cooldownMin * 60_000;
    const last = this.telegramSentAt.get(key) ?? 0;
    if (!force && now - last < cooldownMs) return 'skipped';

    const ok = await this.telegram.sendIntelCaution(
      {
        symbol: result.symbol,
        directionLean: result.directionLean,
        tradeMode: result.tradeMode,
        eventRisk: result.eventRisk,
        avgNewsSentiment: result.avgNewsSentiment,
        priceLabel: result.priceLabel,
        rangeLowLabel: result.rangeLowLabel,
        rangeHighLabel: result.rangeHighLabel,
        stretchLowLabel: result.stretchLowLabel,
        stretchHighLabel: result.stretchHighLabel,
        atrLabel: result.atrLabel,
        label_mr: result.label_mr,
        label_en: result.label_en,
        nearestHighEvent: result.nearestHighEvent,
      },
      recipient.chatId,
    );
    if (ok) {
      this.telegramSentAt.set(key, now);
      return 'sent';
    }
    return 'failed';
  }

  async broadcastTelegramForOwner(ownerId: string, force = false): Promise<{ sent: number; skipped: number }> {
    if (!this.telegramGloballyAvailable()) return { sent: 0, skipped: 0 };

    await this.settings.assertTelegram(ownerId);
    const doc = await this.settings.getOrCreate(ownerId);
    if (doc.telegramEnabled === false || doc.intelCautionTelegramEnabled === false) {
      return { sent: 0, skipped: 0 };
    }
    const chatId = this.settings.newsBroadcastChatId(doc);
    if (!chatId) return { sent: 0, skipped: 0 };

    const recipient: IntelCautionTelegramRecipient = {
      ownerId,
      chatId,
      intervalMin: Math.min(60, Math.max(2, Math.floor(doc.intelCautionTelegramIntervalMin ?? 5))),
      cooldownMin: Math.min(120, Math.max(5, Math.floor(doc.intelCautionTelegramCooldownMin ?? 15))),
    };
    return this.deliverForRecipient(recipient, force, true);
  }

  private async deliverForRecipient(
    recipient: IntelCautionTelegramRecipient,
    force: boolean,
    ignoreInterval: boolean,
  ): Promise<{ sent: number; skipped: number }> {
    const now = Date.now();
    if (!ignoreInterval && !force) {
      const lastTick = this.ownerIntervalAt.get(recipient.ownerId) ?? 0;
      if (now - lastTick < recipient.intervalMin * 60_000) {
        return { sent: 0, skipped: 1 };
      }
    }
    this.ownerIntervalAt.set(recipient.ownerId, now);

    const { visible } = await this.settings.symbolView(recipient.ownerId);
    const symbols = defaultSymbols(this.config).filter(visible);
    let sent = 0;
    let skipped = 0;

    for (const symbol of symbols) {
      const result = await this.forSymbol(symbol);
      if (!force && !this.shouldTelegramBroadcast(result)) {
        skipped++;
        continue;
      }
      const outcome = await this.sendGuideToChat(recipient, result, now, force);
      if (outcome === 'sent') sent++;
      else if (outcome === 'skipped') skipped++;
    }

    return { sent, skipped };
  }

  /** Scheduled: respects each user's Fusion settings (toggle, interval, cooldown, news chat). */
  async broadcastTelegram(): Promise<{ sent: number; skipped: number }> {
    if (!this.telegramGloballyAvailable()) return { sent: 0, skipped: 0 };

    const recipients = await this.settings.listIntelCautionTelegramRecipients();
    if (!recipients.length) return { sent: 0, skipped: 0 };

    let sent = 0;
    let skipped = 0;
    for (const recipient of recipients) {
      const r = await this.deliverForRecipient(recipient, false, false);
      sent += r.sent;
      skipped += r.skipped;
    }

    if (sent) this.logger.log(`Intel caution Telegram: sent=${sent}, skipped=${skipped}`);
    return { sent, skipped };
  }

  async forSymbol(symbolRaw?: string): Promise<IntelCautionResult> {
    const symbol = (symbolRaw || 'XAUUSD').toUpperCase();
    const now = Date.now();

    const [headlines, calendarRows] = await Promise.all([
      this.news.list(30, symbol),
      this.calendar.listUpcoming(50, true),
    ]);

    const newsLite = headlines.map((r) => ({
      sentiment: Number(r.sentiment) || 0,
      impactScore: Number(r.impactScore) || 0,
      minutesAgo: r.minutesAgo,
    }));
    const avgNewsSentiment = weightedNewsSentiment(newsLite);
    const directionLean = directionLeanFromSentiment(avgNewsSentiment);

    const symEvents = calendarRows
      .filter((ev) => !ev.symbols?.length || ev.symbols.includes(symbol))
      .map((ev) => {
        const eventAt = new Date(ev.eventAt);
        const minutesUntil = Math.round((eventAt.getTime() - now) / 60000);
        return { title: ev.title, impact: ev.impact, eventAt, minutesUntil };
      })
      .filter((ev) => ev.minutesUntil >= -40 && ev.minutesUntil <= 120);

    const calLite: CalendarEventLite[] = symEvents.map((e) => ({
      title: e.title,
      impact: e.impact,
      eventAt: e.eventAt,
      minutesUntil: e.minutesUntil,
    }));
    const eventRisk = eventRiskFromCalendar(calLite);
    const tradeMode = tradeCautionMode(eventRisk, directionLean);

    const highSorted = symEvents
      .filter((e) => (e.impact || '').toLowerCase() === 'high')
      .sort((a, b) => Math.abs(a.minutesUntil) - Math.abs(b.minutesUntil));
    const nearestHigh = highSorted[0];

    const candles = await this.market.getClosesForAnalysis(symbol, '15m', 50);
    let price: number | undefined;
    let atr15m: number | undefined;
    let candlesMissing = false;

    if (candles.length) {
      const last = candles[candles.length - 1];
      price = last.close;
      const highs = candles.map((c) => c.high);
      const lows = candles.map((c) => c.low);
      const closes = candles.map((c) => c.close);
      atr15m = atr(highs, lows, closes) ?? undefined;
    } else {
      candlesMissing = true;
    }

    let rangeLow: number | undefined;
    let rangeHigh: number | undefined;
    let stretchLow: number | undefined;
    let stretchHigh: number | undefined;
    let priceLabel: string | undefined;
    let rangeLowLabel: string | undefined;
    let rangeHighLabel: string | undefined;
    let stretchLowLabel: string | undefined;
    let stretchHighLabel: string | undefined;
    let atrLabel: string | undefined;

    if (price != null && atr15m != null && atr15m > 0) {
      const bands = computeIntelCautionBands(price, atr15m, eventRisk);
      rangeLow = bands.rangeLow;
      rangeHigh = bands.rangeHigh;
      stretchLow = bands.stretchLow;
      stretchHigh = bands.stretchHigh;
      priceLabel = formatPriceString(symbol, price);
      rangeLowLabel = formatPriceString(symbol, rangeLow);
      rangeHighLabel = formatPriceString(symbol, rangeHigh);
      stretchLowLabel = formatPriceString(symbol, stretchLow);
      stretchHighLabel = formatPriceString(symbol, stretchHigh);
      atrLabel = formatPriceString(symbol, atr15m);
    }

    const copy = buildIntelCautionCopy({
      symbol,
      lean: directionLean,
      risk: eventRisk,
      mode: tradeMode,
      avgSentiment: avgNewsSentiment,
      priceLabel: priceLabel ?? '—',
      rangeLowLabel: rangeLowLabel ?? '—',
      rangeHighLabel: rangeHighLabel ?? '—',
      stretchLowLabel: stretchLowLabel ?? '—',
      stretchHighLabel: stretchHighLabel ?? '—',
      nearestHighTitle: nearestHigh?.title,
      nearestHighMin: nearestHigh?.minutesUntil,
    });

    return {
      symbol,
      evaluatedAt: new Date().toISOString(),
      price,
      priceLabel,
      atr15m,
      atrLabel,
      directionLean,
      avgNewsSentiment,
      eventRisk,
      tradeMode,
      rangeLow,
      rangeHigh,
      stretchLow,
      stretchHigh,
      rangeLowLabel,
      rangeHighLabel,
      stretchLowLabel,
      stretchHighLabel,
      nearestHighEvent: nearestHigh
        ? { title: nearestHigh.title, minutesUntil: nearestHigh.minutesUntil, impact: nearestHigh.impact }
        : undefined,
      upcomingForSymbol: symEvents.slice(0, 6).map((e) => ({
        title: e.title,
        impact: e.impact,
        minutesUntil: e.minutesUntil,
        eventAt: e.eventAt.toISOString(),
      })),
      candlesMissing,
      ...copy,
    };
  }
}