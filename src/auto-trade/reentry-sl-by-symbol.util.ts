/**
 * Re-entry stop distance per symbol. One number for every symbol cannot work: 5 points is normal on XAUUSD,
 * inside the spread on BTCUSD and 11% of the price on XAGUSD. Used for both the profit-protection re-entry and
 * the AI re-entry of the loss guard; a symbol that is not listed uses the general points setting.
 */
export type ReentrySlRow = { symbol: string; points: number };

export const REENTRY_SL_LIMITS = { maxRows: 30, minPoints: 0.00001, maxPoints: 100_000 } as const;

/** Same key for broker variants: XAUUSDm, XAUUSD.r and GOLD → XAUUSD; US30.cash → US30CASH. */
export function reentrySymbolKey(symbol: string): string {
  const s = String(symbol ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.startsWith('GOLD')) return 'XAUUSD';
  if (s.startsWith('SILVER')) return 'XAGUSD';
  return /^[A-Z]{6}/.exec(s)?.[0] ?? s;
}

/** Valid rows only, one per symbol (the last wins). undefined stays undefined: "not sent", not "cleared". */
export function normalizeReentrySlRows(raw: unknown): ReentrySlRow[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return [];
  const rows = new Map<string, ReentrySlRow>();
  for (const item of raw as Array<Partial<ReentrySlRow> | null>) {
    const symbol = reentrySymbolKey(item?.symbol ?? '');
    const points = Number(item?.points);
    if (!symbol || !Number.isFinite(points) || points < REENTRY_SL_LIMITS.minPoints) continue;
    rows.set(symbol, { symbol, points: Math.min(REENTRY_SL_LIMITS.maxPoints, points) });
  }
  return [...rows.values()].slice(0, REENTRY_SL_LIMITS.maxRows);
}

/** Points for this (broker) symbol, else `fallback`. Index names also match by prefix (US30 → US30.cash). */
export function reentrySlPointsFor(rows: ReentrySlRow[] | undefined, symbol: string, fallback: number): number {
  if (!rows?.length) return fallback;
  const key = reentrySymbolKey(symbol);
  const hit = rows.find((r) => r.symbol === key)
    ?? [...rows].sort((a, b) => b.symbol.length - a.symbol.length).find((r) => key.startsWith(r.symbol));
  return hit && hit.points > 0 ? hit.points : fallback;
}
