export type NewsEventTypeKey = 'DEFAULT_HIGH' | 'CPI' | 'NFP' | 'FOMC';

export function classifyNewsEventType(eventName: string): NewsEventTypeKey {
  const n = eventName.trim().toLowerCase();
  if (/\bfomc\b/.test(n) || /\bfed\b.*\b(rate|minutes|speech)\b/.test(n) || /\bpowell\b/.test(n)) {
    return 'FOMC';
  }
  if (/\bnfp\b/.test(n) || /non.?farm/.test(n) || /nonfarm payrolls/.test(n)) return 'NFP';
  if (/\bcpi\b/.test(n) || /consumer price/.test(n)) return 'CPI';
  return 'DEFAULT_HIGH';
}

export const WATCHED_EVENT_PATTERNS: RegExp[] = [
  /\bcpi\b/i,
  /core cpi/i,
  /\bnfp\b/i,
  /non.?farm/i,
  /nonfarm payrolls/i,
  /\bfomc\b/i,
  /fomc minutes/i,
  /interest rate decision/i,
  /federal reserve speech/i,
  /\bpce\b/i,
  /core pce/i,
  /\bgdp\b/i,
  /unemployment rate/i,
  /jobless claims/i,
  /\bppi\b/i,
  /retail sales/i,
  /ism manufacturing/i,
  /ism services/i,
  /\bpowell\b/i,
];

export function isWatchedUsEvent(eventName: string, country: string, currency: string): boolean {
  const c = country.trim().toUpperCase();
  const cur = currency.trim().toUpperCase();
  if (c !== 'US' && cur !== 'USD') return false;
  return WATCHED_EVENT_PATTERNS.some((re) => re.test(eventName));
}