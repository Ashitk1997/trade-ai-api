import { istClock } from '../market/session';
import type { Underlying } from '../broker/broker.types';
import { openingRange } from './opening-range-retest';
import { Bar, Strategy } from './strategy.types';

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * Opening range breakout, bought at the first touch of the broken level, on 5-minute candles.
 * When a candle closes beyond the 09:15 to 09:30 range, a limit order waits at the range high (buy) or low (sell).
 * The stop is the middle of the range and the target is `reward` times the risk.
 * Any number of trades a day, one at a time; each needs a new breakout.
 */
function rangeRetest(options: {
  id: string;
  name: string;
  summary: string;
  reward: number;
  /** Only buy when the range high is above yesterday's high, only sell when the range low is below yesterday's low. */
  beyondPreviousDay?: boolean;
  expiryDayOnly?: readonly Underlying[];
}): Strategy {
  return {
    id: options.id,
    name: options.name,
    summary: options.summary,
    side: 'BOTH',
    timeframes: [5],
    defaultSlBuffer: 0,
    oneAtATime: true,
    expiryDayOnly: options.expiryDayOnly,
    evaluate(bars, { slBufferPoints, timeframe }, freeFrom = 0) {
      const range = openingRange(bars, timeframe);
      const newest = bars.length - 1;
      // A candle that began before the last trade ended is part of that trade's move, not a new breakout.
      if (!range || newest < range.next || bars[newest].time <= freeFrom) return null;
      const { high, low } = range;
      const bar = bars[newest];
      const before = bars[newest - 1].close;
      const buy = bar.close > high && before <= high;
      if (!buy && !(bar.close < low && before >= low)) return null;

      const entry = buy ? high : low;
      if (options.beyondPreviousDay) {
        const previous = previousDay(bars);
        if (!previous || (buy ? entry <= previous.high : entry >= previous.low)) return null;
      }
      const sign = buy ? 1 : -1;
      const stopLoss = (high + low) / 2 - sign * slBufferPoints;
      const risk = (entry - stopLoss) * sign;
      if (!(risk > 0)) return null;
      return {
        side: buy ? 'BUY' : 'SELL',
        entryType: 'LIMIT',
        entry: round(entry),
        stopLoss: round(stopLoss),
        target: round(entry + sign * risk * options.reward),
        barTime: bar.time,
      };
    },
  };
}

/** High and low of the last trading day before the newest candle's day. */
function previousDay(bars: Bar[]): { high: number; low: number } | null {
  const { midnight } = istClock(bars[bars.length - 1].time);
  let end = bars.length - 1;
  while (end >= 0 && bars[end].time >= midnight) end -= 1;
  if (end < 0) return null;
  const start = istClock(bars[end].time).midnight;
  let high = -Infinity;
  let low = Infinity;
  for (let i = end; i >= 0 && bars[i].time >= start; i -= 1) {
    high = Math.max(high, bars[i].high);
    low = Math.min(low, bars[i].low);
  }
  return { high, low };
}

export const OPENING_RANGE_MIDPOINT = rangeRetest({
  id: 'OPENING_RANGE_MIDPOINT', name: '15m Range Retest (50% SL)', reward: 2,
  summary: 'Trades the first retest after the 9:15 to 9:30 range breaks. Stop at the middle of the range, target 1:2.',
});

/**
 * Chosen by testing 2022 to 2024 and checking on 2025 and 2026: a far target, so winners run until 15:15, and only
 * breakouts that are also beyond yesterday's range. On BANKNIFTY it lost on most days, so there it trades only on expiry day.
 */
export const OPENING_RANGE_PREVIOUS_DAY = rangeRetest({
  id: 'OPENING_RANGE_PREVIOUS_DAY', name: '15m Range + PDH/PDL Retest (1:5)', reward: 5, beyondPreviousDay: true,
  summary: 'Opening range breakouts that also clear yesterday\'s high or low. A far 1:5 target lets winners run. BANKNIFTY only on expiry day.',
  expiryDayOnly: ['BANKNIFTY'],
});
