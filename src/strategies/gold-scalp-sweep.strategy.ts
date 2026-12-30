import { evaluateGoldScalpLive } from './gold-scalp-live';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import {
  assembleGoldScalpSetup,
  GoldScalpBarSet,
  GoldScalpSetup,
  type ScalpFrames,
} from './gold-scalping.strategy';
import { LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

export { loadGoldScalpBarSet, type GoldScalpBarSet } from './gold-scalping.strategy';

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
  return evaluateGoldScalpLive({
    label: 'Gold Scalp Sweep',
    frame: 'H4',
    keyPrefix: 'GOLD_SCALP_SWEEP',
    signalBars: input.goldScalpBars.h4,
    stopBars: input.goldScalpBars.h1,
    signalSec: SMC_PERIOD_SEC.H4,
    stopSec: SMC_PERIOD_SEC.H1,
    bid: input.bid,
    scan: (h4, h1) => scanGoldScalpSweepSetups(h4, h1, input.params, input.symbol),
    noSetup: 'Latest H4 is not a sweep + reclaim (prior H4 high/low).',
  });
}
