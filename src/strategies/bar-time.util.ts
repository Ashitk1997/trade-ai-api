import { PriceBar } from './strategy.types';

/** Converts a candle `time` (broker server clock) to real UTC seconds. */
export type BarTimeToUtc = (time: number) => number;

/**
 * Uses the offset of the closest candle at or before `time`, so ranges that cross a broker DST change stay right.
 * Candles without `timeUtc` (public feed, Upstox) are already UTC and come back unchanged.
 */
export function barTimeToUtc(bars: PriceBar[]): BarTimeToUtc {
  const offsets = bars
    .filter((bar) => typeof bar.timeUtc === 'number' && bar.timeUtc > 0)
    .map((bar) => ({ time: bar.time, offset: bar.time - bar.timeUtc! }))
    .sort((a, b) => a.time - b.time);
  if (!offsets.length) return (time) => time;
  return (time) => {
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (offsets[mid].time <= time) lo = mid;
      else hi = mid - 1;
    }
    return time - offsets[lo].offset;
  };
}

/** `nowSec` (real UTC) on the clock of the candles: MT5 candle times are broker server time, 2 to 3 hours ahead of UTC. */
export function nowOnBarClock(bars: PriceBar[], nowSec: number): number {
  for (let i = bars.length - 1; i >= 0; i -= 1) {
    const { time, timeUtc } = bars[i];
    if (typeof timeUtc === 'number' && timeUtc > 0) return nowSec + time - timeUtc;
  }
  return nowSec;
}
