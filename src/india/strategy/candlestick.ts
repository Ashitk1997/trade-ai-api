import { Bar, Setup, Side, Strategy, StrategyParams } from './strategy.types';

/**
 * The six candlestick patterns of the platform. The rules are a copy of trade-ai-api's detectors, on
 * purpose: a change made here cannot alter the forex strategies, and the other way round.
 */
interface Pattern {
  high: number;
  low: number;
  entry: number;
  /** Index of the last candle that belongs to the pattern. */
  lastIndex: number;
}

const body = (b: Bar) => Math.abs(b.close - b.open);
const range = (b: Bar) => b.high - b.low;
const top = (b: Bar) => Math.max(b.open, b.close);
const bottom = (b: Bar) => Math.min(b.open, b.close);
const bullish = (b: Bar) => b.close > b.open;
const bearish = (b: Bar) => b.close < b.open;
const strong = (b: Bar) => range(b) > 0 && body(b) / range(b) >= 0.55;
const small = (b: Bar) => range(b) > 0 && body(b) / range(b) <= 0.35;
const TICK = 0.05;
const MIN_RISK_REWARD = 0.5;
const roundTick = (price: number) => Math.round(Math.round(price / TICK) * TICK * 100) / 100;

function engulfing(bars: Bar[], side: Side): Pattern | null {
  const [prev, cur] = bars.slice(-2);
  const turned = side === 'BUY' ? bearish(prev) && bullish(cur) : bullish(prev) && bearish(cur);
  if (!turned || top(cur) < top(prev) || bottom(cur) > bottom(prev) || body(cur) <= body(prev)) return null;
  return {
    high: Math.max(prev.high, cur.high),
    low: Math.min(prev.low, cur.low),
    entry: side === 'BUY' ? cur.high : cur.low,
    lastIndex: bars.length - 1,
  };
}

function star(bars: Bar[], side: Side): Pattern | null {
  const [a, b, c] = bars.slice(-3);
  const turned = side === 'BUY' ? bearish(a) && bullish(c) : bullish(a) && bearish(c);
  if (!turned || !strong(a) || !small(b)) return null;
  const middle = (a.open + a.close) / 2;
  if (side === 'BUY' ? c.close <= middle : c.close >= middle) return null;
  return {
    high: Math.max(a.high, b.high, c.high),
    low: Math.min(a.low, b.low, c.low),
    entry: side === 'BUY' ? c.high : c.low,
    lastIndex: bars.length - 1,
  };
}

/** Hammer (BUY) and shooting star (SELL): the newest candle must confirm the direction. */
function longWick(bars: Bar[], side: Side): Pattern | null {
  const [bar, confirm] = bars.slice(-2);
  if (!small(bar)) return null;
  const size = Math.max(body(bar), TICK * 0.01);
  const upper = bar.high - top(bar);
  const lower = bottom(bar) - bar.low;
  const [wick, other] = side === 'BUY' ? [lower, upper] : [upper, lower];
  if (wick < size * 2 || other > size) return null;
  if (side === 'BUY' ? !bullish(confirm) : !bearish(confirm)) return null;
  return { high: bar.high, low: bar.low, entry: side === 'BUY' ? bar.high : bar.low, lastIndex: bars.length - 2 };
}

/** Nearest swing beyond the entry, using only pivots with two closed candles on both sides. */
function nearestSwing(bars: Bar[], entry: number, side: Side, lastIndex: number): number | null {
  let best: number | null = null;
  const end = Math.min(lastIndex - 1, bars.length - 3);
  for (let i = 2; i <= end; i += 1) {
    const around = [bars[i - 2], bars[i - 1], bars[i + 1], bars[i + 2]];
    if (side === 'BUY') {
      const { high } = bars[i];
      if (high > entry && around.every((b) => high > b.high) && (best === null || high < best)) best = high;
    } else {
      const { low } = bars[i];
      if (low < entry && around.every((b) => low < b.low) && (best === null || low > best)) best = low;
    }
  }
  return best;
}

/** Target = the nearer of 1:2 and the previous swing; skipped when that pays less than half the risk. */
export function buildSetup(pattern: Pattern, side: Side, bars: Bar[], params: StrategyParams): Setup | null {
  const sign = side === 'BUY' ? 1 : -1;
  const entry = roundTick(pattern.entry);
  const stopLoss = roundTick((side === 'BUY' ? pattern.low : pattern.high) - sign * params.slBufferPoints);
  const risk = (entry - stopLoss) * sign;
  if (!(risk > 0)) return null;
  const swing = nearestSwing(bars, entry, side, pattern.lastIndex);
  const reward = Math.min(risk * 2, swing === null ? Infinity : (swing - entry) * sign);
  if (reward / risk < MIN_RISK_REWARD) return null;
  return { side, entry, stopLoss, target: roundTick(entry + sign * reward), barTime: bars[bars.length - 1].time };
}

function make(id: string, name: string, side: Side, detect: (bars: Bar[], side: Side) => Pattern | null, summary: string): Strategy {
  return {
    id,
    name,
    summary,
    side,
    evaluate(bars, params) {
      if (bars.length < 3) return null;
      const pattern = detect(bars, side);
      return pattern && buildSetup(pattern, side, bars, params);
    },
  };
}

export const CANDLESTICK_STRATEGIES: Strategy[] = [
  make('BULLISH_ENGULFING', 'Bullish Engulfing', 'BUY', engulfing,
    'A green candle swallows the red one before it. Buys a call when the index breaks the pattern high.'),
  make('MORNING_STAR', 'Morning Star', 'BUY', star, 'Three-candle bottom: a fall, a pause, then a strong rise. Buys a call on the breakout.'),
  make('HAMMER', 'Hammer', 'BUY', longWick, 'A long lower wick after a fall shows buyers stepping in. Buys a call on the breakout.'),
  make('BEARISH_ENGULFING', 'Bearish Engulfing', 'SELL', engulfing,
    'A red candle swallows the green one before it. Buys a put when the index breaks the pattern low.'),
  make('EVENING_STAR', 'Evening Star', 'SELL', star, 'Three-candle top: a rise, a pause, then a strong fall. Buys a put on the breakdown.'),
  make('SHOOTING_STAR', 'Shooting Star', 'SELL', longWick, 'A long upper wick after a rise shows sellers stepping in. Buys a put on the breakdown.'),
];
