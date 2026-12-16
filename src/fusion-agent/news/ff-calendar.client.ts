import axios from 'axios';
import { createHash } from 'crypto';

export interface FfCalendarEvent {
  title: string;
  country: string;
  date: string;
  impact: string;
  forecast?: string;
  previous?: string;
}

const DEFAULT_WEEK_URLS = [
  'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
  'https://nfs.faireconomy.media/ff_calendar_nextweek.json',
];

export function ffEventKey(e: FfCalendarEvent): string {
  const raw = `${e.title}|${e.country}|${e.date}`;
  return createHash('sha1').update(raw).digest('hex').slice(0, 24);
}

export function parseEventTime(iso: string): Date | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function fetchFfCalendarWeek(url: string): Promise<FfCalendarEvent[]> {
  const { data } = await axios.get<FfCalendarEvent[] | { events?: FfCalendarEvent[] }>(url, {
    timeout: 20000,
    headers: { 'User-Agent': 'TradeAIPro/1.0 (fusion-calendar-sync)' },
    validateStatus: (s) => s >= 200 && s < 300,
  });
  if (Array.isArray(data)) return data;
  return data?.events ?? [];
}

/** Merge this week + next week (ForexFactory via faireconomy CDN). */
export async function fetchFfCalendarMerged(urls = DEFAULT_WEEK_URLS): Promise<FfCalendarEvent[]> {
  const byKey = new Map<string, FfCalendarEvent>();
  for (const url of urls) {
    try {
      const rows = await fetchFfCalendarWeek(url);
      for (const row of rows) {
        byKey.set(ffEventKey(row), row);
      }
    } catch {
      /* one feed down — keep the other */
    }
  }
  return [...byKey.values()];
}

/** The event's symbols a user may see; null when the event concerns none of the user's symbols. */
export function visibleEventSymbols(
  event: { country: string; symbols?: string[] },
  visible: (symbol: string) => boolean,
  enabled: readonly string[],
): string[] | null {
  const country = event.country.toUpperCase();
  const tagged = (event.symbols ?? []).filter(visible);
  // Tags cover gold and bitcoin only: a EUR event also concerns an enabled EURUSD.
  const byCurrency = enabled.filter((s) => country.length === 3 && country !== 'ALL' && s.toUpperCase().includes(country));
  const symbols = [...new Set([...tagged, ...byCurrency])];
  if (symbols.length) return symbols;
  return country === 'ALL' && enabled.length ? [...enabled] : null;
}

export function symbolsForCurrency(country: string): string[] {
  const c = country.toUpperCase();
  if (c === 'USD') return ['XAUUSD', 'BTCUSD'];
  if (c === 'EUR' || c === 'GBP' || c === 'JPY' || c === 'AUD' || c === 'CAD') return ['XAUUSD'];
  if (c === 'ALL') return ['XAUUSD', 'BTCUSD'];
  return ['XAUUSD'];
}