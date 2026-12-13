import { priceDigits } from './chart-trade-levels.util';
import { markLadderTargetTouches, simulateHalfProfitTrail } from './half-profit-trail.util';
import { capStopLossPointsDistance } from './stop-loss-cap.util';
import { isFxSpotSessionOpen } from './strategy-ist-calendar.util';
import { BacktestTrade, LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

export const EMA200_PERIOD = { M5: 300, M15: 900 } as const;

export interface Ema200Setup {
  side: 'BUY' | 'SELL';
  time: number;
  entryPrice: number;
  stopLoss: number;
  /** Full target at EMA 200 (TP3). */
  takeProfit: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  timeframe: 'M5' | 'M15';
}

/** Split the distance from entry to EMA 200 into thirds: TP1 ⅓, TP2 ⅔, TP3 = EMA 200. */
export function ema200SplitTargets(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  ema200: number,
): { tp1: number; tp2: number; tp3: number } {
  const span = Math.abs(ema200 - entry);
  if (span <= 0) {
    const flat = roundPx(symbol, ema200);
    return { tp1: flat, tp2: flat, tp3: flat };
  }
  const dir = side === 'BUY' ? 1 : -1;
  const third = span / 3;
  return {
    tp1: roundPx(symbol, entry + dir * third),
    tp2: roundPx(symbol, entry + dir * third * 2),
    tp3: roundPx(symbol, ema200),
  };
}

/** SMA of the first `period` closes, then the standard EMA. Earlier slots stay empty so a fresh series cannot hug the latest price. */
function emaSeries(values: number[], period: number): number[] {
  const out = Array.from({ length: values.length }, () => Number.NaN);
  if (values.length < period || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

/** Price on the chart where EMA fast and slow intersect between the prior bar and the signal bar. */
export function emaCrossoverEntryPrice(
  bar: PriceBar,
  fastPrev: number,
  fastNow: number,
  slowPrev: number,
  slowNow: number,
  symbol: string,
): number {
  const denom = fastNow - fastPrev - (slowNow - slowPrev);
  let cross = (fastNow + slowNow) / 2;
  if (Math.abs(denom) > 1e-12) {
    const t = Math.min(1, Math.max(0, (slowPrev - fastPrev) / denom));
    cross = fastPrev + t * (fastNow - fastPrev);
  }
  const bounded = Math.min(bar.high, Math.max(bar.low, cross));
  return roundPx(symbol, bounded);
}

function periods(params: StrategyParams) {
  const fastPeriod = Math.max(2, Math.floor(params.fastPeriod ?? 20));
  const slowPeriod = Math.max(fastPeriod + 1, Math.floor(params.slowPeriod ?? 50));
  const targetPeriod = Math.max(slowPeriod + 1, Math.floor(params.emaTargetPeriod ?? 200));
  const stopPoints = Math.max(0.01, capStopLossPointsDistance(params.stopLossPoints ?? 10));
  return { fastPeriod, slowPeriod, targetPeriod, stopPoints };
}

function setupAt(
  bars: PriceBar[],
  index: number,
  fast: number[],
  slow: number[],
  target: number[],
  params: StrategyParams,
  symbol: string,
  timeframe: 'M5' | 'M15',
): Ema200Setup | undefined {
  if (index < 1) return undefined;
  if (![fast[index - 1], fast[index], slow[index - 1], slow[index], target[index]].every(Number.isFinite)) return undefined;
  const crossedUp = fast[index - 1] <= slow[index - 1] && fast[index] > slow[index];
  const crossedDown = fast[index - 1] >= slow[index - 1] && fast[index] < slow[index];
  if (!crossedUp && !crossedDown) return undefined;
  const side = crossedUp ? 'BUY' as const : 'SELL' as const;
  const { stopPoints } = periods(params);
  const entryPrice = emaCrossoverEntryPrice(
    bars[index],
    fast[index - 1],
    fast[index],
    slow[index - 1],
    slow[index],
    symbol,
  );
  const ema200 = roundPx(symbol, target[index]);
  if (side === 'BUY' && !(ema200 > entryPrice)) return undefined;
  if (side === 'SELL' && !(ema200 < entryPrice)) return undefined;
  const stopLoss = roundPx(symbol, side === 'BUY' ? entryPrice - stopPoints : entryPrice + stopPoints);
  const { tp1, tp2, tp3 } = ema200SplitTargets(symbol, side, entryPrice, ema200);
  return {
    side,
    time: bars[index].time,
    entryPrice,
    stopLoss,
    takeProfit: tp3,
    takeProfit1: tp1,
    takeProfit2: tp2,
    takeProfit3: tp3,
    timeframe,
  };
}

export function scanEma200Crosses(
  bars: PriceBar[],
  params: StrategyParams,
  symbol = 'XAUUSD',
  timeframe: 'M5' | 'M15' = 'M5',
  rangeFromSec?: number,
): Ema200Setup[] {
  const { fastPeriod, slowPeriod, targetPeriod } = periods(params);
  if (bars.length < targetPeriod + 2) return [];
  const closes = bars.map((bar) => bar.close);
  const fast = emaSeries(closes, fastPeriod);
  const slow = emaSeries(closes, slowPeriod);
  const target = emaSeries(closes, targetPeriod);
  const setups: Ema200Setup[] = [];
  let openUntil = -1;
  let rangeEntered = rangeFromSec === undefined;
  for (let i = targetPeriod; i < bars.length; i += 1) {
    if (!rangeEntered && rangeFromSec !== undefined && bars[i].time >= rangeFromSec) {
      rangeEntered = true;
      openUntil = -1;
    }
    if (i <= openUntil) continue;
    const setup = setupAt(bars, i, fast, slow, target, params, symbol, timeframe);
    if (!setup) continue;
    setups.push(setup);
    openUntil = bars.length - 1;
    for (let j = i + 1; j < bars.length; j += 1) {
      const bar = bars[j];
      const stopHit = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
      const targetHit = setup.side === 'BUY' ? bar.high >= setup.takeProfit : bar.low <= setup.takeProfit;
      if (stopHit || targetHit) {
        openUntil = j;
        break;
      }
    }
  }
  return setups;
}

export function freshEma200Setup(
  bars: PriceBar[],
  params: StrategyParams,
  symbol: string,
  timeframe: 'M5' | 'M15',
  periodSec: number,
  nowSec: number,
): Ema200Setup | undefined {
  const closed = bars.filter((bar) => bar.time + periodSec <= nowSec);
  if (closed.length < 3) return undefined;
  const { fastPeriod, slowPeriod, targetPeriod } = periods(params);
  if (closed.length < targetPeriod + 2) return undefined;
  const closes = closed.map((bar) => bar.close);
  const fast = emaSeries(closes, fastPeriod);
  const slow = emaSeries(closes, slowPeriod);
  const target = emaSeries(closes, targetPeriod);
  return setupAt(closed, closed.length - 1, fast, slow, target, params, symbol, timeframe);
}

export function evaluateEma200Live(input: {
  symbol: string;
  params: StrategyParams;
  m5: PriceBar[];
  m15: PriceBar[];
  bid: number;
  ask: number;
  nowSec?: number;
}): LiveSignalEvaluation {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  if (!isFxSpotSessionOpen(nowSec)) {
    return { signal: 'HOLD', note: 'Weekend market break — no EMA 200 cross live signal (Sat–Sun IST).' };
  }
  const frames: Array<{ name: 'M5' | 'M15'; bars: PriceBar[]; period: number }> = [
    { name: 'M5', bars: input.m5, period: EMA200_PERIOD.M5 },
    { name: 'M15', bars: input.m15, period: EMA200_PERIOD.M15 },
  ];
  for (const frame of frames) {
    const setup = freshEma200Setup(frame.bars, input.params, input.symbol, frame.name, frame.period, nowSec);
    if (!setup) continue;
    const stopPoints = periods(input.params).stopPoints;
    const targetOk = setup.side === 'BUY'
      ? setup.takeProfit3 > setup.entryPrice
      : setup.takeProfit3 < setup.entryPrice;
    if (!targetOk) {
      return {
        signal: 'HOLD',
        note: `${frame.name} EMA 20 crossed EMA 50, but EMA 200 is not beyond the cross entry.`,
      };
    }
    return {
      signal: setup.side,
      alertKey: `EMA_200:${frame.name}:${setup.time}`,
      entryPrice: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit: setup.takeProfit3,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
      note: `${frame.name} EMA 20 crossed ${setup.side === 'BUY' ? 'above' : 'below'} EMA 50 at ${setup.entryPrice}. SL ${stopPoints} pts at ${setup.stopLoss}. TP1 ${setup.takeProfit1}, TP2 ${setup.takeProfit2}, TP3 (EMA 200) ${setup.takeProfit3}.`,
    };
  }
  return { signal: 'HOLD', note: 'No fresh EMA 20/50 cross on the latest closed M5 or M15 candle.' };
}

function markEmaTargetTouches(
  side: 'BUY' | 'SELL',
  entry: number,
  tp1: number,
  tp2: number,
  tp3: number,
  price: number,
  hits: { tp1Hit: boolean; tp2Hit: boolean; tp3Hit: boolean },
) {
  markLadderTargetTouches(side, entry, tp1, tp2, tp3, price, hits);
}

export type Ema200LadderSimOptions = {
  symbol?: string;
  trailBufferPoints?: number;
  trailSlAfterTarget?: number;
  peakLockPct?: number;
};

export function simulateEma200Ladder(
  setup: Pick<Ema200Setup, 'side' | 'entryPrice' | 'stopLoss' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3' | 'time'>,
  bars: PriceBar[],
  options: Ema200LadderSimOptions = {},
): {
  exit: 'STOP_LOSS' | 'TARGET_3' | 'OPEN';
  exitPrice: number;
  exitTime: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
} {
  const outcome = simulateHalfProfitTrail(
    {
      side: setup.side,
      entryPrice: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
      time: setup.time,
    },
    bars,
    { symbol: options.symbol, peakLockPct: options.peakLockPct },
  );
  return {
    exit: outcome.exit === 'STOP_LOSS' ? 'STOP_LOSS' : outcome.exit === 'OPEN' ? 'OPEN' : 'TARGET_3',
    exitPrice: outcome.exitPrice,
    exitTime: outcome.exitTime,
    tp1Hit: outcome.tp1Hit,
    tp2Hit: outcome.tp2Hit,
    tp3Hit: outcome.tp3Hit,
  };
}

/**
 * Report P&L: profit to the highest target touched (TP3 → TP2 → TP1).
 * Only when no target was hit does a stop-out count as a loss at the exit price.
 */
export function emaLadderReportGrossPoints(
  setup: Pick<Ema200Setup, 'side' | 'entryPrice' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3'>,
  outcome: {
    exit: string;
    exitPrice: number;
    tp1Hit: boolean;
    tp2Hit: boolean;
    tp3Hit: boolean;
  },
): number {
  const dir = setup.side === 'BUY' ? 1 : -1;
  const pts = (price: number) => Math.round((price - setup.entryPrice) * dir * 100) / 100;
  if (outcome.exit === 'STOP_LOSS' || outcome.exit === 'OPEN') return pts(outcome.exitPrice);
  if (outcome.exit === 'TARGET_3' || outcome.tp3Hit) return pts(setup.takeProfit3);
  if (outcome.tp2Hit) return pts(setup.takeProfit2);
  if (outcome.tp1Hit) return pts(setup.takeProfit1);
  return pts(outcome.exitPrice);
}

export function simulateEma200Trades(
  bars: PriceBar[],
  params: StrategyParams,
  symbol = 'XAUUSD',
  timeframe: 'M5' | 'M15' = 'M5',
): BacktestTrade[] {
  const setups = scanEma200Crosses(bars, params, symbol, timeframe);
  const trades: BacktestTrade[] = [];
  for (const setup of setups) {
    const outcome = simulateEma200Ladder(setup, bars, {
      symbol,
      trailBufferPoints: params.trailBufferPoints ?? 2,
      trailSlAfterTarget: params.trailSlAfterTarget ?? 2,
    });
    const points = setup.side === 'BUY'
      ? outcome.exitPrice - setup.entryPrice
      : setup.entryPrice - outcome.exitPrice;
    trades.push({
      side: setup.side,
      entryTime: setup.time,
      entryPrice: setup.entryPrice,
      exitTime: outcome.exitTime,
      exitPrice: outcome.exitPrice,
      points,
    });
  }
  return trades;
}

export function ema200Lines(bars: PriceBar[], params: StrategyParams) {
  const { fastPeriod, slowPeriod, targetPeriod } = periods(params);
  const closes = bars.map((bar) => bar.close);
  return {
    fastPeriod,
    slowPeriod,
    targetPeriod,
    fast: emaSeries(closes, fastPeriod),
    slow: emaSeries(closes, slowPeriod),
    target: emaSeries(closes, targetPeriod),
  };
}
