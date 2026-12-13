import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildEconomicEventId } from '../news-event-id.util';
import type { NewsCalendarProvider, NewsImportance, ProviderCalendarRow } from '../news-provider.types';
import { NewsDynamicConfigService } from '../news-dynamic-config.service';

type FmpRow = {
  date?: string;
  country?: string;
  event?: string;
  currency?: string;
  previous?: number | string | null;
  estimate?: number | string | null;
  actual?: number | string | null;
  impact?: string;
};

@Injectable()
export class FmpNewsProvider implements NewsCalendarProvider {
  readonly id = 'fmp';
  private readonly logger = new Logger(FmpNewsProvider.name);

  constructor(
    private readonly config: ConfigService,
    private readonly dynamic: NewsDynamicConfigService,
  ) {}

  private baseUrl(): string {
    return (
      this.config.get<string>('NEWS_API_BASE_URL')?.trim()
      || 'https://financialmodelingprep.com/stable/economic-calendar'
    );
  }

  private apiKey(): string {
    return this.config.get<string>('NEWS_API_KEY')?.trim() || '';
  }

  async fetchRange(from: Date, to: Date): Promise<ProviderCalendarRow[]> {
    const key = this.apiKey();
    if (!key) {
      this.logger.warn('NEWS_API_KEY missing — calendar sync skipped.');
      return [];
    }
    const fromStr = from.toISOString().slice(0, 10);
    const toStr = to.toISOString().slice(0, 10);
    const url = new URL(this.baseUrl());
    url.searchParams.set('from', fromStr);
    url.searchParams.set('to', toStr);
    url.searchParams.set('apikey', key);

    const response = await fetch(url.toString(), { signal: AbortSignal.timeout(25_000) });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const snippet = body.slice(0, 280);
      if (response.status === 402 || /restricted endpoint/i.test(snippet)) {
        throw new Error(
          `FMP calendar HTTP 402: economic calendar is not included on your FMP plan. Upgrade at financialmodelingprep.com or set NEWS_PROVIDER=trading_economics.`,
        );
      }
      throw new Error(`FMP calendar HTTP ${response.status}: ${snippet}`);
    }
    const rows = (await response.json()) as FmpRow[];
    if (!Array.isArray(rows)) return [];

    const out: ProviderCalendarRow[] = [];
    for (const row of rows) {
      const event = row.event?.trim();
      const country = row.country?.trim().toUpperCase() || '';
      const currency = row.currency?.trim().toUpperCase() || '';
      if (!event || !row.date) continue;
      if (!(await this.dynamic.matchesCalendarFilter(event, country, currency))) continue;
      const dateUtc = parseFmpDateUtc(row.date);
      if (!dateUtc) continue;
      const importance = mapImpact(row.impact);
      const actual = formatNullableValue(row.actual);
      const status = actual !== null ? 'RELEASED' : dateUtc.getTime() > Date.now() ? 'UPCOMING' : 'RELEASED';
      const dateUtcIso = dateUtc.toISOString();
      out.push({
        eventId: buildEconomicEventId({ source: 'fmp', country, event, dateUtcIso }),
        event,
        country: country || 'US',
        currency: currency || 'USD',
        dateUtc,
        importance,
        actual,
        forecast: formatNullableValue(row.estimate),
        previous: formatNullableValue(row.previous),
        revisedPrevious: null,
        status: status as ProviderCalendarRow['status'],
        source: 'fmp',
      });
    }
    return out;
  }
}

function mapImpact(raw: string | undefined): NewsImportance {
  const v = raw?.trim().toLowerCase();
  if (v === 'high') return 'HIGH';
  if (v === 'medium') return 'MEDIUM';
  return 'LOW';
}

function formatNullableValue(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

function parseFmpDateUtc(raw: string): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('T')) {
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const normalized = trimmed.replace(' ', 'T');
  const withZ = normalized.endsWith('Z') ? normalized : `${normalized}Z`;
  const d = new Date(withZ);
  return Number.isNaN(d.getTime()) ? null : d;
}
