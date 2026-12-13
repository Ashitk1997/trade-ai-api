/**
 * Latest Fusion direction per owner and symbol, for features outside the Fusion agent (loss-guard AI re-entry).
 * Score: average Fusion finalScore over the symbol's timeframes, −10 (SELL) … +10 (BUY).
 */

/** Broker symbols (XAUUSDm, XAUUSD.r, GOLD#) and Fusion symbols map to one key. */
export function fusionSymbolKey(symbol: string): string {
  const s = String(symbol ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.startsWith('GOLD')) return 'XAUUSD';
  if (s.startsWith('SILVER')) return 'XAGUSD';
  const letters = /^[A-Z]{6}/.exec(s);
  return letters ? letters[0] : s;
}

export type FusionScoreRow = { symbol: string; finalScore: number };

/** Average score per symbol key. Rows with a non-finite score are skipped. */
export function fusionScoresBySymbol(rows: FusionScoreRow[]): Map<string, number> {
  const sums = new Map<string, { total: number; n: number }>();
  for (const row of rows) {
    if (!Number.isFinite(row.finalScore)) continue;
    const key = fusionSymbolKey(row.symbol);
    if (!key) continue;
    const acc = sums.get(key) ?? { total: 0, n: 0 };
    acc.total += row.finalScore;
    acc.n += 1;
    sums.set(key, acc);
  }
  const out = new Map<string, number>();
  for (const [key, acc] of sums) out.set(key, Math.round((acc.total / acc.n) * 100) / 100);
  return out;
}

/** Scores older than this are ignored (the Fusion agent runs every ~3 minutes). */
export const FUSION_DIRECTION_MAX_AGE_MS = 10 * 60_000;
