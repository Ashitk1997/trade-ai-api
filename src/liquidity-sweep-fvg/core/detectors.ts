import { LsfFvgDirection, LsfSweepDirection, PriceBar } from './types';

/** Wick above PDH is enough; the candle does not have to close back inside. */
export function isPdhSweep(bar: PriceBar, pdh: number): boolean {
  return bar.high > pdh;
}

/** Wick below PDL is enough; the candle does not have to close back inside. */
export function isPdlSweep(bar: PriceBar, pdl: number): boolean {
  return bar.low < pdl;
}

/** Breakout: the candle must close above PDH; a wick alone is not enough. */
export function isPdhBreakout(bar: PriceBar, pdh: number): boolean {
  return bar.close > pdh;
}

/** Breakout: the candle must close below PDL; a wick alone is not enough. */
export function isPdlBreakout(bar: PriceBar, pdl: number): boolean {
  return bar.close < pdl;
}

export function sweepDirectionsOnBar(bar: PriceBar, pdh: number, pdl: number): LsfSweepDirection[] {
  const out: LsfSweepDirection[] = [];
  if (isPdhSweep(bar, pdh)) out.push('PDH');
  if (isPdlSweep(bar, pdl)) out.push('PDL');
  return out;
}

export interface DetectedFvg {
  direction: LsfFvgDirection;
  high: number;
  low: number;
}

/**
 * Three-candle fair value gap confirmed by the candle at `index`.
 * Bullish: low[index] > high[index-2] → zone high = low[index], zone low = high[index-2].
 * Bearish: high[index] < low[index-2] → zone high = low[index-2], zone low = high[index].
 */
export function detectFvgAt(bars: PriceBar[], index: number): DetectedFvg | null {
  if (index < 2 || index >= bars.length) return null;
  const first = bars[index - 2];
  const third = bars[index];
  if (third.low > first.high) return { direction: 'BULLISH', high: third.low, low: first.high };
  if (third.high < first.low) return { direction: 'BEARISH', high: first.low, low: third.high };
  return null;
}
