import { completedBars } from './smc/smc-detect';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import { isFxSpotSessionOpen, tradeOnSelectedDays } from './strategy-ist-calendar.util';
import {
  assembleGoldScalpSetup,
  GoldScalpBarSet,
  GoldScalpSetup,
  isGoldScalpEntryH4Active,
  type ScalpFrames,
} from './gold-scalping.strategy';
import { LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

export { loadGoldScalpBarSet, type GoldScalpBarSet } from './gold-scalping.strategy';

function h4BarsForLiveScan(rawH4: PriceBar[], h4Closed: PriceBar[], entryTime: number): PriceBar[] {
  if (h4Closed.some((bar) => bar.time === entryTime)) return h4Closed;
  const forming = rawH4.find((bar) => bar.time === entryTime);
  if (forming) return [...h4Closed, forming];
  return h4Closed;
}

export function resolveGoldScalpSweepParams(params: StrategyParams | Record<string, number>) {
  const read = (key: string, fallback: number) => {
    const value = params[key as keyof StrategyParams];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    sweepLookback: Math.max(1, Math.floor(read('sweepLookback', 1))),
    minSweepPoints: Math.max(0, read('minSweepPoints', 0.5)),
  };
}

function priorRangeLow(h4: PriceBar[], endIndex: number, lookback: number): number {
  let low = Number.POSITIVE_INFINITY;
  for (let j = endIndex - lookback; j < endIndex; j += 1) {
    if (j < 0) continue;
    low = Math.min(low, h4[j].low);
  }
  return low;
}

function priorRangeHigh(h4: PriceBar[], endIndex: number, lookback: number): number {
  let high = Number.NEGATIVE_INFINITY;
  for (let j = endIndex - lookback; j < endIndex; j += 1) {
    if (j < 0) continue;
    high = Math.max(high, h4[j].high);
  }
  return high;
}

function detectSweepSide(
  signal: PriceBar,
  refLow: number,
  refHigh: number,
  minSweepPoints: number,
): 'BUY' | 'SELL' | null {
  const sweptLow = signal.low < refLow - minSweepPoints && signal.close > refLow;
  const sweptHigh = signal.high > refHigh + minSweepPoints && signal.close < refHigh;
  if (sweptLow && sweptHigh) return null;
  if (sweptLow) return 'BUY';
  if (sweptHigh) return 'SELL';
  return null;
}

/** H4 sweep + reclaim on prior lookback range; entry = next H4 open (same risk/TP ladder as GOLD_SCALP). */
export function scanGoldScalpSweepSetups(
  h4: PriceBar[],
  h1: PriceBar[],
  params: StrategyParams | Record<string, number>,
  symbol: string,
  frames?: ScalpFrames,
): GoldScalpSetup[] {
  const { sweepLookback, minSweepPoints } = resolveGoldScalpSweepParams(params);
  const setups: GoldScalpSetup[] = [];
  if (h4.length < sweepLookback + 2 || h1.length < 4) return setups;

  for (let i = sweepLookback; i < h4.length - 1; i += 1) {
    const signal = h4[i];
    const entryBar = h4[i + 1];
    const refLow = priorRangeLow(h4, i, sweepLookback);
    const refHigh = priorRangeHigh(h4, i, sweepLookback);
    if (!Number.isFinite(refLow) || !Number.isFinite(refHigh)) continue;

    const side = detectSweepSide(signal, refLow, refHigh, minSweepPoints);
    if (!side) continue;

    const tag =
      side === 'BUY'
        ? `H4 swept low ${refLow.toFixed(2)} + reclaim`
        : `H4 swept high ${refHigh.toFixed(2)} + reclaim`;
    const setup = assembleGoldScalpSetup(symbol, side, signal, entryBar, h1, params, tag, frames);
    if (setup) setups.push(setup);
  }
  return setups;
}

export function evaluateGoldScalpSweepLive(input: {
  symbol: string;
  params: StrategyParams;
  goldScalpBars: GoldScalpBarSet;
  ask: number;
  bid: number;
}): LiveSignalEvaluation {
  const now = Math.floor(Date.now() / 1000);
  if (!isFxSpotSessionOpen(now)) {
    return { signal: 'HOLD', note: 'Weekend market break — no Gold Scalp Sweep live signal (Sat–Sun IST).' };
  }
  const h4Closed = completedBars(input.goldScalpBars.h4, SMC_PERIOD_SEC.H4, now);
  const h1 = completedBars(input.goldScalpBars.h1, SMC_PERIOD_SEC.H1, now);
  if (h4Closed.length < 1 || h1.length < 4) {
    return { signal: 'HOLD', note: 'Gold Scalp Sweep is waiting for closed H4 and H1 candles.' };
  }
  const signalBar = h4Closed.at(-1)!;
  const entryTime = signalBar.time + SMC_PERIOD_SEC.H4;
  if (!tradeOnSelectedDays(entryTime, 'ALL')) {
    return { signal: 'HOLD', note: 'Entry H4 falls on weekend (backtest excludes Sat–Sun IST).' };
  }
  if (now < entryTime) {
    return { signal: 'HOLD', note: 'Signal H4 closed — waiting for next H4 open (backtest entry time).' };
  }
  if (!isGoldScalpEntryH4Active(entryTime, now)) {
    return {
      signal: 'HOLD',
      note: 'Entry H4 ended — wait for the next H4 sweep + reclaim setup.',
    };
  }
  const h4ForScan = h4BarsForLiveScan(input.goldScalpBars.h4, h4Closed, entryTime);
  const setups = scanGoldScalpSweepSetups(h4ForScan, h1, input.params, input.symbol);
  const fresh = setups.find((row) => row.signalTime === signalBar.time && row.entryTime === entryTime);
  if (!fresh) {
    return { signal: 'HOLD', note: 'Latest H4 is not a sweep + reclaim (prior H4 high/low).' };
  }
  return {
    signal: fresh.side,
    alertKey: `GOLD_SCALP_SWEEP:${fresh.signalTime}`,
    setupEntryTime: fresh.entryTime,
    note: fresh.reason,
    entryPrice: fresh.entryPrice,
    stopLoss: fresh.stopLoss,
    takeProfit: fresh.takeProfit1,
    takeProfit1: fresh.takeProfit1,
    takeProfit2: fresh.takeProfit2,
    takeProfit3: fresh.takeProfit3,
  };
}