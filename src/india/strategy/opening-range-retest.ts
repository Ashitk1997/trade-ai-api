import { istClock, SESSION_OPEN } from '../market/session';
import { Bar, Setup, Side, Strategy } from './strategy.types';

const MINUTES = 5;
const RANGE_MINUTES = 15; // 09:15 to 09:30
const round = (value: number) => Math.round(value * 100) / 100;

/**
 * High and low of 09:15 to 09:30 on the newest candle's day, and the index of the first candle after it.
 * Candles longer than that (a 60-minute backtest) use their first candle as the range.
 */
export function openingRange(bars: Bar[], minutes = MINUTES): { high: number; low: number; next: number } | null {
  const newest = bars[bars.length - 1];
  if (!newest) return null;
  const open = istClock(newest.time).midnight + SESSION_OPEN;
  const start = bars.findIndex((bar) => bar.time >= open);
  const count = Math.max(1, Math.round(RANGE_MINUTES / minutes));
  const range = bars.slice(start, start + count);
  // With a candle missing the range would be wrong, and so would every trade of the day.
  if (range.length < count || range.some((bar, i) => bar.time !== open + i * minutes * 60)) return null;
  return {
    high: Math.max(...range.map((bar) => bar.high)),
    low: Math.min(...range.map((bar) => bar.low)),
    next: start + count,
  };
}

/** One side of the opening range: a close beyond the level, then a candle that touches it and closes beyond it again. */
class Retest {
  private broken = false;
  private swing = 0;

  constructor(private readonly side: Side, private readonly level: number) {}

  reset() {
    this.broken = false;
  }

  /** The swing low (BUY) or high (SELL) since the breakout when this candle confirms the retest, else null. */
  next(bar: Bar, previous: Bar): number | null {
    const buy = this.side === 'BUY';
    const beyond = buy ? bar.close > this.level : bar.close < this.level;
    const extreme = buy ? bar.low : bar.high;
    if (!this.broken) {
      const wasInside = buy ? previous.close <= this.level : previous.close >= this.level;
      if (!beyond || !wasInside) return null;
      this.broken = true;
      this.swing = extreme;
      return null;
    }
    this.swing = buy ? Math.min(this.swing, extreme) : Math.max(this.swing, extreme);
    const touched = buy ? extreme <= this.level : extreme >= this.level;
    return beyond && touched ? this.swing : null;
  }
}

/**
 * Opening range breakout and retest on 5-minute candles, from the user's TradingView script
 * "PDH PDL + 15m Range + 5m Retest PRO V5". The script only draws the previous day's high and low, so they are not used.
 * After the retest a limit order waits at the range high (buy) or low (sell). Half is sold at 1:1, then the stop
 * moves to the entry; the rest is sold at 1:2. Any number of trades a day, one at a time.
 */
export const OPENING_RANGE_RETEST: Strategy = {
  id: 'OPENING_RANGE_RETEST',
  name: 'Opening Range Retest',
  summary: 'Waits for the opening range to break and be retested, then enters at the range edge. Half is booked at 1:1, the rest at 1:2.',
  side: 'BOTH',
  timeframes: [5],
  evenLots: true,
  defaultSlBuffer: 0.1, // 2 ticks
  oneAtATime: true,
  evaluate(bars, { slBufferPoints, timeframe = MINUTES }, freeFrom = 0) {
    const range = openingRange(bars, timeframe);
    if (!range) return null;
    const { high, low } = range;
    const buy = new Retest('BUY', high);
    const sell = new Retest('SELL', low);

    let setup: Setup | null = null;
    for (let i = range.next; i < bars.length; i += 1) {
      setup = null;
      const bar = bars[i];
      // Nothing is followed while an earlier trade is waiting or open.
      if (bar.time + timeframe * 60 <= freeFrom) continue;
      const swingLow = buy.next(bar, bars[i - 1]);
      if (swingLow !== null) setup = build('BUY', high, swingLow - slBufferPoints, bar.time);
      if (!setup) {
        const swingHigh = sell.next(bar, bars[i - 1]);
        if (swingHigh !== null) setup = build('SELL', low, swingHigh + slBufferPoints, bar.time);
      }
      // Also after an older retest that was not traded: the next trade needs a new breakout.
      if (setup) {
        buy.reset();
        sell.reset();
      }
    }
    return setup;
  },
};

function build(side: Side, entry: number, stopLoss: number, barTime: number): Setup | null {
  const risk = side === 'BUY' ? entry - stopLoss : stopLoss - entry;
  if (!(risk > 0)) return null;
  const sign = side === 'BUY' ? 1 : -1;
  return {
    side,
    entryType: 'LIMIT',
    entry: round(entry),
    stopLoss: round(stopLoss),
    target1: round(entry + sign * risk),
    target: round(entry + sign * risk * 2),
    barTime,
  };
}
