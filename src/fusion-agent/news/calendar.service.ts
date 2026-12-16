import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { FfCalendarEventDoc } from './schemas/calendar-event.schema';
import {
  fetchFfCalendarMerged,
  ffEventKey,
  parseEventTime,
  symbolsForCurrency,
  visibleEventSymbols,
} from './ff-calendar.client';
import { istDayRange } from '../alerts/alert-outcome.util';
import { TelegramService } from '../alerts/telegram.service';
import { SettingsService } from '../settings/settings.service';

export type FusionCalendarListRow = {
  title: string;
  country: string;
  impact: string;
  forecast?: string;
  previous?: string;
  symbols: string[];
  eventAt: string;
};

@Injectable()
export class CalendarService implements OnModuleInit {
  private readonly logger = new Logger(CalendarService.name);
  private lastSyncAt = 0;

  constructor(
    @InjectModel(FfCalendarEventDoc.name) private readonly model: Model<FfCalendarEventDoc>,
    private readonly config: ConfigService,
    private readonly telegram: TelegramService,
    private readonly fusionSettings: SettingsService,
  ) {}

  private calendarFeedUrls(): string[] {
    const multi = this.config.get<string>('FF_CALENDAR_URLS');
    if (multi?.trim()) {
      return multi.split(',').map((s) => s.trim()).filter(Boolean);
    }
    const single = this.config.get<string>('FF_CALENDAR_URL');
    if (single?.trim()) return [single.trim()];
    return [];
  }

  /** Stored events for UI — broader than Telegram pre-alerts. */
  private syncCurrencies(): Set<string> {
    const raw =
      this.config.get('FF_CALENDAR_SYNC_CURRENCIES') ??
      this.config.get('FF_CALENDAR_CURRENCIES') ??
      'USD,EUR,GBP,JPY,CAD,AUD,CHF,NZD';
    return new Set(raw.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean));
  }

  private syncImpacts(): Set<string> {
    const raw =
      this.config.get('FF_CALENDAR_SYNC_IMPACTS') ??
      this.config.get('FF_CALENDAR_IMPACTS') ??
      'High,Medium,Low';
    return new Set(raw.split(',').map((s: string) => s.trim().toLowerCase()).filter(Boolean));
  }

  /** Telegram pre-alert filter (usually USD-only). */
  private alertCurrencies(): Set<string> {
    const raw = this.config.get('FF_CALENDAR_CURRENCIES') ?? 'USD';
    return new Set(raw.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean));
  }

  private alertImpacts(): Set<string> {
    const raw = this.config.get('FF_CALENDAR_IMPACTS') ?? 'High,Medium';
    return new Set(raw.split(',').map((s: string) => s.trim().toLowerCase()).filter(Boolean));
  }

  private alertWindowMin(): number {
    return Number(this.config.get('FF_CALENDAR_ALERT_MIN') ?? 5);
  }

  private alertWindowMax(): number {
    return Number(this.config.get('FF_CALENDAR_ALERT_MAX') ?? 10);
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.syncWeek(true);
    } catch (e) {
      this.logger.warn(`FF calendar initial sync: ${(e as Error).message}`);
    }
  }

  private syncCooldownMs(): number {
    const min = Number(this.config.get('FF_CALENDAR_SYNC_MIN_INTERVAL_MIN') ?? 55);
    return min * 60 * 1000;
  }

  private serializeCalendarRow(row: {
    title?: unknown;
    country?: unknown;
    impact?: unknown;
    forecast?: unknown;
    previous?: unknown;
    symbols?: unknown;
    eventAt?: unknown;
  }): FusionCalendarListRow {
    const eventAt = row.eventAt;
    const symbols = Array.isArray(row.symbols)
      ? row.symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
      : [];
    return {
      title: String(row.title ?? ''),
      country: String(row.country ?? ''),
      impact: String(row.impact ?? 'Low'),
      forecast: row.forecast != null && row.forecast !== '' ? String(row.forecast) : undefined,
      previous: row.previous != null && row.previous !== '' ? String(row.previous) : undefined,
      symbols,
      eventAt:
        eventAt instanceof Date
          ? eventAt.toISOString()
          : typeof eventAt === 'string'
            ? eventAt
            : '',
    };
  }

  /** Calendar of one user: only events that concern symbols that are on for them. */
  async listUpcomingForOwner(ownerId: string, limit = 40, upcomingOnly = true): Promise<FusionCalendarListRow[]> {
    const { visible, enabled } = await this.fusionSettings.symbolView(ownerId);
    const rows = await this.listUpcoming(100, upcomingOnly);
    return rows
      .flatMap((row) => {
        const symbols = visibleEventSymbols(row, visible, enabled);
        return symbols ? [{ ...row, symbols }] : [];
      })
      .slice(0, Math.max(1, limit));
  }

  async listUpcoming(limit = 40, upcomingOnly = true): Promise<FusionCalendarListRow[]> {
    const until = new Date(Date.now() + 14 * 86400 * 1000);
    const { start: istStart } = istDayRange(new Date());
    const since = upcomingOnly
      ? new Date(istStart.getTime() - 2 * 3600 * 1000)
      : new Date(Date.now() - 48 * 3600 * 1000);

    const query = () =>
      this.model
        .find({ eventAt: { $gte: since, $lte: until } })
        .sort({ eventAt: 1 })
        .limit(Math.min(100, Math.max(1, limit)))
        .lean();

    let rows = await query();
    if (!rows.length) {
      await this.syncWeek(true);
      rows = await query();
    }

    return rows.map((row) =>
      this.serializeCalendarRow({
        title: row.title,
        country: row.country,
        impact: row.impact,
        forecast: row.forecast,
        previous: row.previous,
        symbols: row.symbols,
        eventAt: row.eventAt,
      }),
    );
  }

  async syncWeek(force = false): Promise<{ synced: number; skipped: boolean }> {
    const now = Date.now();
    if (!force && now - this.lastSyncAt < this.syncCooldownMs()) {
      return { synced: 0, skipped: true };
    }

    const urls = this.calendarFeedUrls();
    const rows = urls.length ? await fetchFfCalendarMerged(urls) : await fetchFfCalendarMerged();
    const currencies = this.syncCurrencies();
    const impacts = this.syncImpacts();
    let synced = 0;

    for (const row of rows) {
      const country = (row.country || '').toUpperCase();
      if (country !== 'ALL' && currencies.size && !currencies.has(country)) continue;
      const impact = (row.impact || 'Low').toLowerCase();
      if (impacts.size && !impacts.has(impact)) continue;

      const eventAt = parseEventTime(row.date);
      if (!eventAt) continue;

      const key = ffEventKey(row);
      await this.model.findOneAndUpdate(
        { eventKey: key },
        {
          $set: {
            title: row.title,
            country,
            eventAt,
            impact: row.impact,
            forecast: row.forecast,
            previous: row.previous,
            symbols: symbolsForCurrency(country),
          },
          $setOnInsert: { eventKey: key },
        },
        { upsert: true },
      );
      synced++;
    }

    this.lastSyncAt = now;
    this.logger.log(`FF calendar sync: ${synced} events (filtered)`);
    return { synced, skipped: false };
  }

  async checkPreAlerts(): Promise<{ sent: number }> {
    if (this.config.get('FUSION_AGENT_CALENDAR_ALERTS') === 'false') return { sent: 0 };

    const minWin = this.alertWindowMin();
    const maxWin = this.alertWindowMax();
    const now = Date.now();
    const from = new Date(now + minWin * 60 * 1000);
    const to = new Date(now + maxWin * 60 * 1000);

    const due = await this.model
      .find({
        eventAt: { $gte: from, $lte: to },
        preAlertSentAt: { $exists: false },
      })
      .lean();

    let sent = 0;
    const alertCountries = this.alertCurrencies();
    const alertImpacts = this.alertImpacts();

    for (const ev of due) {
      const country = (ev.country || '').toUpperCase();
      if (country !== 'ALL' && alertCountries.size && !alertCountries.has(country)) continue;
      const impact = (ev.impact || 'Low').toLowerCase();
      if (alertImpacts.size && !alertImpacts.has(impact)) continue;

      const minutesUntil = Math.round((new Date(ev.eventAt).getTime() - now) / 60000);
      if (this.config.get('TELEGRAM_BOT_TOKEN')) {
        const chats = await this.fusionSettings.listTelegramBroadcastChats('calendar', ({ visible, enabled }) =>
          visibleEventSymbols({ country, symbols: ev.symbols }, visible, enabled),
        );
        let posted = false;
        for (const { chatId, symbols } of chats) {
          const ok = await this.telegram.sendCalendarPreAlert(
            {
              title: ev.title,
              country: ev.country,
              impact: ev.impact,
              eventAt: ev.eventAt,
              forecast: ev.forecast,
              previous: ev.previous,
              symbols,
              minutesUntil,
            },
            chatId,
          );
          if (ok) posted = true;
        }
        if (!posted) continue;
      }
      await this.model.updateOne({ _id: ev._id }, { $set: { preAlertSentAt: new Date() } });
      sent++;
    }

    if (sent) this.logger.log(`FF calendar pre-alerts: ${sent}`);
    return { sent };
  }
}