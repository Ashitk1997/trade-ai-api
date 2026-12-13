import { PriceBar } from '../../strategies/strategy.types';

export function candleBody(bar: PriceBar): number {
  return Math.abs(bar.close - bar.open);
}

export function candleRange(bar: PriceBar): number {
  return bar.high - bar.low;
}

export function upperWick(bar: PriceBar): number {
  const top = Math.max(bar.open, bar.close);
  return bar.high - top;
}

export function lowerWick(bar: PriceBar): number {
  const bottom = Math.min(bar.open, bar.close);
  return bottom - bar.low;
}

export function isBullish(bar: PriceBar): boolean {
  return bar.close > bar.open;
}

export function isBearish(bar: PriceBar): boolean {
  return bar.close < bar.open;
}

export function bodyTop(bar: PriceBar): number {
  return Math.max(bar.open, bar.close);
}

export function bodyBottom(bar: PriceBar): number {
  return Math.min(bar.open, bar.close);
}

/** Current real body fully engulfs previous real body (same direction rules applied separately). */
export function bodyEngulfs(current: PriceBar, previous: PriceBar): boolean {
  return bodyTop(current) >= bodyTop(previous) && bodyBottom(current) <= bodyBottom(previous)
    && candleBody(current) > candleBody(previous);
}

export function stronglyBearish(bar: PriceBar, minBodyRatio = 0.55): boolean {
  if (!isBearish(bar)) return false;
  const range = candleRange(bar);
  if (range <= 0) return false;
  return candleBody(bar) / range >= minBodyRatio;
}

export function stronglyBullish(bar: PriceBar, minBodyRatio = 0.55): boolean {
  if (!isBullish(bar)) return false;
  const range = candleRange(bar);
  if (range <= 0) return false;
  return candleBody(bar) / range >= minBodyRatio;
}

export function smallRealBody(bar: PriceBar, maxBodyRatio = 0.35): boolean {
  const range = candleRange(bar);
  if (range <= 0) return false;
  return candleBody(bar) / range <= maxBodyRatio;
}

export function recentBearishMove(bars: PriceBar[], endIndex: number, lookback = 5): boolean {
  if (endIndex < lookback) return false;
  const start = bars[endIndex - lookback].close;
  const end = bars[endIndex].close;
  return end < start;
}

export function recentBullishMove(bars: PriceBar[], endIndex: number, lookback = 5): boolean {
  if (endIndex < lookback) return false;
  const start = bars[endIndex - lookback].close;
  const end = bars[endIndex].close;
  return end > start;
}