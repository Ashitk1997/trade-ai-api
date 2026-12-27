import { groupMinutes } from '../backtest/simulate';
import { Bar, Side, Strategy } from './strategy.types';

const FAST = 9;
const SLOW = 15;
const ATR = 14;
/** Both EMAs must have moved this share of the ATR per candle, on average over the last SLOPE_CANDLES. */
const MIN_SLOPE = 0.1;
const SLOPE_CANDLES = 5;
const REWARD = 3;
/** The larger candles whose EMAs must point the same way, in minutes. */
const TREND_TIMEFRAMES = [15, 60];
/** Fewer larger candles than this do not give a settled EMA. */
const MIN_TREND_CANDLES = 45;

const round = (value: number) => Math.round(value * 100) / 100;

/** The exponential moving average at every candle. */
function ema(bars: Bar[], length: number): number[] {
  const weight = 2 / (length + 1);
  let value = bars[0].close;
  return bars.map((bar) => (value = bar.close * weight + value * (1 - weight)));
}

function atr(bars: Bar[]): number {
  let value = bars[0].high - bars[0].low;
  for (let i = 1; i < bars.length; i += 1) {
    const before = bars[i - 1].close;
    value = (value * (ATR - 1) + Math.max(bars[i].high, before) - Math.min(bars[i].low, before)) / ATR;
  }
  return value;
}

/** Whether the candle turns towards `side`: a pin bar (long wick on the other side), or it engulfs the one before. */
function rejects(bar: Bar, before: Bar, side: Side): boolean {
  const range = bar.high - bar.low;
  if (!(range > 0)) return false;
  const buy = side === 'BUY';
  const wick = buy ? Math.min(bar.open, bar.close) - bar.low : bar.high - Math.max(bar.open, bar.close);
  if (wick >= 2 * Math.abs(bar.close - bar.open) && wick >= 0.6 * range) return true;
  return buy
    ? bar.close > bar.open && before.close < before.open && bar.close >= before.open && bar.open <= before.close
    : bar.close < bar.open && before.close > before.open && bar.close <= before.open && bar.open >= before.close;
}

/** Whether EMA 9 is on the trade's side of EMA 15 on the newest larger candle that has closed by `now`. */
function trendAgrees(bars: Bar[], timeframe: number, side: Side, now: number): boolean {
  const larger = groupMinutes(bars, timeframe).filter((bar) => bar.time + timeframe * 60 <= now);
  if (larger.length < MIN_TREND_CANDLES) return false;
  const difference = ema(larger, FAST)[larger.length - 1] - ema(larger, SLOW)[larger.length - 1];
  return side === 'BUY' ? difference > 0 : difference < 0;
}

/**
 * 9 & 15 EMA pullback on 5-minute candles, after the scalping method made popular by Mayank Raj (The Trade Room). The
 * exact rules here are our own reading of it. In a clear trend the index comes back to EMA 9, a rejection candle closes
 * on the trend's side of EMA 15, and the break of that candle is bought.
 * Tested on 2022 to 2026 it only about broke even after costs, so it is paper only.
 */
export const EMA_PULLBACK: Strategy = {
  id: 'EMA_PULLBACK',
  name: '9/15 EMA Pullback (1:3)',
  summary: 'In a 5-minute trend, waits for a pullback to the 9 EMA and a rejection candle (pin bar or engulfing), then trades the break of that candle. The 15-minute and 1-hour EMAs must agree. SL beyond the candle, target 1:3.',
  side: 'BOTH',
  timeframes: [5],
  defaultSlBuffer: 0,
  oneAtATime: true,
  paperOnly: true,
  // 60-minute candles: seven a day.
  lookbackDays: 30,
  evaluate(bars, { slBufferPoints, timeframe = 5 }, freeFrom = 0) {
    const last = bars.length - 1;
    if (last < SLOPE_CANDLES) return null;
    const bar = bars[last];
    const closedAt = bar.time + timeframe * 60;
    if (closedAt <= freeFrom) return null;
    const side = (['BUY', 'SELL'] as const).find((one) => rejects(bar, bars[last - 1], one));
    if (!side) return null;

    const sign = side === 'BUY' ? 1 : -1;
    const fast = ema(bars, FAST);
    const slow = ema(bars, SLOW);
    const extreme = side === 'BUY' ? bar.low : bar.high;
    if ((fast[last] - slow[last]) * sign <= 0) return null;
    if ((extreme - fast[last]) * sign > 0 || (bar.close - slow[last]) * sign <= 0) return null;
    const least = MIN_SLOPE * SLOPE_CANDLES * atr(bars);
    if ([fast, slow].some((line) => (line[last] - line[last - SLOPE_CANDLES]) * sign < least)) return null;
    // In a backtest on longer candles, only the frames above them are left to agree.
    if (!TREND_TIMEFRAMES.filter((one) => one > timeframe).every((one) => trendAgrees(bars, one, side, closedAt))) return null;

    const entry = side === 'BUY' ? bar.high : bar.low;
    const stopLoss = extreme - sign * slBufferPoints;
    return {
      side,
      entryType: 'STOP',
      entry: round(entry),
      stopLoss: round(stopLoss),
      target: round(entry + (entry - stopLoss) * REWARD),
      barTime: bar.time,
    };
  },
};
