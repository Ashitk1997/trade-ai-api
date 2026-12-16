import { LsfLtfOutcome, LsfLtfQuery, LsfLtfResolver, PriceBar } from './types';
import { sortUniqueBars } from './previous-day-levels';

function limitTouched(query: LsfLtfQuery, bar: PriceBar): boolean {
  return query.side === 'BUY'
    ? bar.low + query.spreadPoints <= query.entry
    : bar.high >= query.entry;
}

function stopTouched(query: LsfLtfQuery, bar: PriceBar): boolean {
  return query.side === 'BUY'
    ? bar.low <= query.stopLoss
    : bar.high + query.spreadPoints >= query.stopLoss;
}

function targetTouched(query: LsfLtfQuery, bar: PriceBar): boolean {
  return query.side === 'BUY'
    ? bar.high >= query.takeProfit
    : bar.low + query.spreadPoints <= query.takeProfit;
}

/**
 * Resolves a candle where SL and TP may both have been touched, using lower-timeframe candles (M1/M5).
 * Returns null when the data cannot tell (no bars, or both levels inside one lower-timeframe candle).
 * On the fill candle, only touches at or after the lower-timeframe candle that filled count; a TP touch
 * inside that same candle is ignored because it may have come before the fill.
 */
export function createLtfResolver(ltfBars: PriceBar[]): LsfLtfResolver {
  const sorted = sortUniqueBars(ltfBars);
  return (query) => {
    const end = query.barTime + query.periodSec;
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].time < query.barTime) lo = mid + 1;
      else hi = mid;
    }
    const window: PriceBar[] = [];
    for (let i = lo; i < sorted.length && sorted[i].time < end; i += 1) window.push(sorted[i]);
    if (!window.length) return null;

    let start = 0;
    if (query.fillOnThisBar) {
      start = window.findIndex((bar) => limitTouched(query, bar));
      if (start < 0) return null;
      const fillBar = window[start];
      if (stopTouched(query, fillBar)) return 'SL';
      start += 1;
    }
    for (let i = start; i < window.length; i += 1) {
      const sl = stopTouched(query, window[i]);
      const tp = targetTouched(query, window[i]);
      if (sl && tp) return null;
      if (sl) return 'SL';
      if (tp) return 'TP';
    }
    return 'NONE' satisfies LsfLtfOutcome;
  };
}
