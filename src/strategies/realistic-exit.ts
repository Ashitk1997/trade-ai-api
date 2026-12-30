import { trailedStop, type SharedTrailRule } from './shared-exit';
import { slTrailReached, slTrailShare, slTrailStep } from './sl-trail';
import type { PriceBar } from './strategy.types';

/**
 * "Realistic result" of the backtest. The entries are those of the backtest; only the end of each trade is worked out
 * again, on the smallest candles there are, the way a broker would do it: the SL counts from the entry on, the trailing
 * SL follows only prices already seen, a target never pays more than its own price, and the spread is paid.
 */
export interface CandleSeries { periodSec: number; bars: PriceBar[] }

/** Spread in price units when the user gave none. Gold: a little above what brokers quote in quiet hours. */
export const REALISTIC_GOLD_SPREAD = 0.3;
export const isGold = (symbol: string) => /^(XAUUSD|GOLD)/i.test(symbol.trim());

export interface RealisticTrade {
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  /** Start of the candle in which the trade begins (candle clock). */
  start: number;
  /** The price reaches the entry inside that candle, which ends at this time. Missing: the trade begins at its open. */
  touchUntil?: number;
  /** Price that closes the trade; missing when only the SL does. */
  target?: number;
  trail: Exclude<SharedTrailRule, 'ATR'>;
  /** From here on the SL may move. */
  trailFrom: number;
  lockPct?: number;
  /** First target of the strategy, for the step of the SL trail. */
  tp1?: number;
  lots: number;
}

export interface RealisticExit { exit: 'STOP_LOSS' | 'BREAKEVEN' | 'TARGET' | 'OPEN'; exitPrice: number; exitTime: number; points: number }

/** Index of the first candle at or after `time`. */
function firstFrom(bars: PriceBar[], time: number): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (bars[mid].time < time) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** The smallest candles that are there from the start of the trade on; `own` are the strategy's own. */
export function seriesFor(start: number, finer: CandleSeries[], own: PriceBar[]): PriceBar[] {
  return [...finer].sort((a, b) => a.periodSec - b.periodSec)
    .find(({ bars }) => bars.length > 0 && bars[0].time <= start && bars[bars.length - 1].time >= start)?.bars ?? own;
}

export function realisticExit(trade: RealisticTrade, bars: PriceBar[]): RealisticExit {
  const { side, entry } = trade;
  const dir = side === 'BUY' ? 1 : -1;
  const against = side === 'BUY' ? 'SELL' : 'BUY';
  const gain = (price: number) => (price - entry) * dir;
  const step = trade.trail === 'STEP' && trade.target !== undefined
    ? slTrailStep(trade.symbol, entry, trade.tp1 ?? trade.target, trade.target) : undefined;
  let stop = trade.stopLoss;
  let best = entry;
  let stepped = false;
  let entered = trade.touchUntil === undefined;
  const end = (exit: RealisticExit['exit'], exitPrice: number, exitTime: number): RealisticExit => {
    const share = stepped ? slTrailShare(trade.lots) : 0;
    return { exit, exitPrice, exitTime, points: (step === undefined ? 0 : gain(step) * share) + gain(exitPrice) * (1 - share) };
  };
  const stopped = (price: number, time: number) => end(stepped ? 'BREAKEVEN' : 'STOP_LOSS', price, time);

  let last: PriceBar | undefined;
  for (let i = firstFrom(bars, trade.start); i < bars.length; i += 1) {
    const bar = bars[i];
    const far = dir > 0 ? bar.high : bar.low;
    const near = dir > 0 ? bar.low : bar.high;
    if (!entered) {
      // Prices of other candles can miss the entry by a little: then the trade begins with the next candle.
      if (bar.time >= trade.touchUntil!) entered = true;
      else {
        if (bar.low <= entry && bar.high >= entry) {
          entered = true;
          last = bar;
          // Only the close is surely after the entry.
          if (slTrailReached(against, bar.close, stop)) return stopped(stop, bar.time);
        }
        continue;
      }
    }
    // A candle that opens beyond the SL fills at its open.
    if (slTrailReached(against, near, stop)) return stopped(last && gain(bar.open) < gain(stop) ? bar.open : stop, bar.time);
    last = bar;
    if (trade.target !== undefined && slTrailReached(side, far, trade.target)) {
      if (step !== undefined && bar.time >= trade.trailFrom) stepped = true;
      return end('TARGET', trade.target, bar.time);
    }
    if (bar.time < trade.trailFrom) continue;
    if (gain(far) > gain(best)) best = far;
    if (step !== undefined && !stepped && slTrailReached(side, far, step)) {
      stepped = true;
      stop = entry;
    } else if (trade.trail === 'PEAK') {
      stop = trailedStop({ side, fill: entry, stopLoss: stop, best, lockPct: trade.lockPct ?? 50, symbol: trade.symbol });
    }
    // The SL has just moved; a close beyond it means that it was hit on the way back.
    if (slTrailReached(against, bar.close, stop)) return stopped(stop, bar.time);
  }
  return end('OPEN', last?.close ?? entry, last?.time ?? trade.start);
}

export interface RealisticSummary {
  trades: number; wins: number; losses: number; winRate: number; profitFactor: number | null;
  netPoints: number; pnlUsd: number; pnlInr: number; maxDrawdownUsd: number;
}

/** `rows` in time order; open trades must be left out. */
export function realisticSummary(
  rows: Array<{ netPoints: number; pnlUsd: number; pnlInr: number }>, round: (value: number) => number = (value) => Math.round(value * 100) / 100,
): RealisticSummary {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const won = rows.filter((row) => row.netPoints > 0);
  const lost = rows.filter((row) => row.netPoints < 0);
  const loss = -sum(lost.map((row) => row.netPoints));
  let equity = 0;
  let peak = 0;
  let fall = 0;
  for (const row of rows) {
    equity += row.pnlUsd;
    peak = Math.max(peak, equity);
    fall = Math.max(fall, peak - equity);
  }
  const cents = (value: number) => Math.round(value * 100) / 100;
  return {
    trades: rows.length, wins: won.length, losses: lost.length,
    winRate: rows.length ? cents((won.length / rows.length) * 100) : 0,
    profitFactor: loss > 0 ? cents(sum(won.map((row) => row.netPoints)) / loss) : null,
    netPoints: round(sum(rows.map((row) => row.netPoints))),
    pnlUsd: cents(equity), pnlInr: cents(sum(rows.map((row) => row.pnlInr))), maxDrawdownUsd: cents(fall),
  };
}

