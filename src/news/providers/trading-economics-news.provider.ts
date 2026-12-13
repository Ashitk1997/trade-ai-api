import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildEconomicEventId } from '../news-event-id.util';
import { classifyNewsEventType } from '../news-event-patterns';
import type { NewsCalendarProvider, NewsImportance, ProviderCalendarRow } from '../news-provider.types';
import { NewsDynamicConfigService } from '../news-dynamic-config.service';

type TeRow = {
  CalendarId?: string | number;
  Date?: string;
  Country?: string;
  Event?: string;
  Currency?: string;
  Actual?: string | null;
  Previous?: string | null;
  Forecast?: string | null;
  Revised?: string | null;
  Importance?: number;
  LastUpdate?: string;
};

@Injectable()
export class TradingEconomicsNewsProvider implements NewsCalendarProvider {
  readonly id = 'trading_economics';
  private readonly logger = new Logger(TradingEconomicsNewsProvider.name);

  constructor(
    private readonly config: ConfigService,
    private readonly dynamic: NewsDynamicConfigService,
  ) {}

  private credentials(): string {
    const key = this.config.get<string>('NEWS_API_KEY')?.trim() ?? '';
    const secret = this.config.get<string>('NEWS_TE_SECRET')?.trim();
    if (secret) return `${key}:${secret}`;
    return key;
  }

  private baseUrl(): string {
    return (this.config.get<string>('NEWS_API_BASE_URL')?.trim() || 'https://api.tradingeconomics.com').replace(/\/$/, '');
  }

  async fetchRange(from: Date, to: Date): Promise<ProviderCalendarRow[]> {
    const c = this.credentials();
    if (!c) {
      this.logger.warn('NEWS_API_KEY missing for Trading Economics.');
      return [];
    }
    const fromStr = from.toISOString().slice(0, 10);
    const toStr = to.toISOString().slice(0, 10);
    const url = `${this.baseUrl()}/calendar/country/united%20states/${fromStr}/${toStr}?c=${encodeURIComponent(c)}&f=json`;
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Trading Economics HTTP ${response.status}: ${body.slice(0, 200)}`);
    }
    const rows = (await response.json()) as TeRow[];
    if (!Array.isArray(rows)) return [];

    const filters = await this.dynamic.calendarFilters();
    const out: ProviderCalendarRow[] = [];
    for (const row of rows) {
      const event = row.Event?.trim();
      if (!event || !row.Date) continue;
      const dateUtc = new Date(row.Date);
      if (Number.isNaN(dateUtc.getTime())) continue;
      const country = 'US';
      const currency = row.Currency?.trim().toUpperCase() || 'USD';
      const actual = formatTeValue(row.Actual);
      const status = actual !== null ? 'RELEASED' : dateUtc.getTime() > Date.now() ? 'UPCOMING' : 'RELEASED';
      const importance = mapTeImportance(row.Importance);
      if (!filters.importance.includes(importance)) continue;
      if (!(await this.dynamic.matchesCalendarFilter(event, country, currency))) continue;
      const eventId =
        row.CalendarId != null
          ? `te-${row.CalendarId}`
          : buildEconomicEventId({
            source: 'trading_economics',
            country,
            event,
            dateUtcIso: dateUtc.toISOString(),
          });
      out.push({
        eventId,
        event,
        country,
        currency,
        dateUtc,
        importance,
        actual,
        forecast: formatTeValue(row.Forecast),
        previous: formatTeValue(row.Previous),
        revisedPrevious: formatTeValue(row.Revised),
        status: status as ProviderCalendarRow['status'],
        source: 'trading_economics',
      });
    }
    return out;
  }
}

function mapTeImportance(raw?: number): NewsImportance {
  if (raw === 3) return 'HIGH';
  if (raw === 2) return 'MEDIUM';
  return 'LOW';
}

function formatTeValue(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const t = String(raw).trim();
  return t === '' || t === '-' ? null : t;
}

export function eventTypeForTeRow(row: ProviderCalendarRow): string {
  return classifyNewsEventType(row.event);
}