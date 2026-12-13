import {
  calculatePipDistance,
  formatPrice,
  getPipSize,
  priceDifferenceToPips,
  slBufferPipsForTimeframeMinutes,
} from '../../candlestick-strategies/core/pip-calculation.util';

/** Map fusion tf (5m, 1h) → candlestick SL buffer keys (5M, 60M). */
export function fusionTimeframeSlKey(timeframe: string): string {
  const t = timeframe.trim().toLowerCase();
  if (t.endsWith('m')) {
    const n = parseInt(t, 10);
    return Number.isFinite(n) && n > 0 ? `${n}M` : '15M';
  }
  if (t.endsWith('h')) {
    const h = parseInt(t, 10);
    return Number.isFinite(h) && h > 0 ? `${h * 60}M` : '60M';
  }
  return '15M';
}

export type FusionScalpLevels = {
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskPips: number;
};

/** ATR-based 1R/2R/3R ladder snapped to pip grid + TF SL buffer (same rules as candlestick stack). */
export function computeFusionScalpLevels(
  symbol: string,
  timeframe: string,
  side: 'BUY' | 'SELL',
  entryRaw: number,
  atr: number,
): FusionScalpLevels {
  const pipSize = getPipSize(symbol);
  const sign = side === 'BUY' ? 1 : -1;
  const key = symbol.trim().toUpperCase();
  const atrMult = key === 'XAUUSD' ? 1 : key === 'BTCUSD' ? 1.2 : 1.5;
  const atrPips = Math.max(1, Math.round(priceDifferenceToPips(symbol, atr * atrMult, pipSize)));
  const bufferPips = slBufferPipsForTimeframeMinutes(fusionTimeframeSlKey(timeframe));
  const minRiskPips = key === 'XAUUSD' ? 8 : key === 'BTCUSD' ? 15 : 12;
  const riskPips = Math.max(minRiskPips, atrPips) + bufferPips;
  const risk = calculatePipDistance(symbol, riskPips, pipSize);
  const entry = formatPrice(symbol, entryRaw);
  const sl = formatPrice(symbol, entry - sign * risk);
  const tp1 = formatPrice(symbol, entry + sign * risk);
  const tp2 = formatPrice(symbol, entry + sign * risk * 2);
  const tp3 = formatPrice(symbol, entry + sign * risk * 3);
  return { entry, sl, tp1, tp2, tp3, riskPips };
}

export function fusionEntryTolerancePrice(symbol: string, tolerancePips: number): number {
  const pips = Math.max(0, tolerancePips);
  return calculatePipDistance(symbol, pips, getPipSize(symbol));
}

export function fusionRiskPips(
  symbol: string,
  entry?: number,
  sl?: number,
): number | undefined {
  if (entry == null || sl == null || !Number.isFinite(entry) || !Number.isFinite(sl)) return undefined;
  return Math.round(priceDifferenceToPips(symbol, Math.abs(entry - sl), getPipSize(symbol)) * 10) / 10;
}