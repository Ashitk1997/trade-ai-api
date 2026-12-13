import { PriceBar } from './strategy.types';
import { SMC_TF } from './smc/smc.types';
import type { SmcBarSet } from './smc/smc.types';
import { resolveLiquiditySweepMode, sweepBarsForMode, type SweepBarSet } from './liquidity-sweep.strategy';

export function inferBarPeriodSeconds(bars: PriceBar[]): number | undefined {
  if (bars.length < 2) return undefined;
  const deltas: number[] = [];
  const start = Math.max(1, bars.length - 48);
  for (let i = start; i < bars.length; i += 1) {
    const delta = bars[i].time - bars[i - 1].time;
    if (delta > 0) deltas.push(delta);
  }
  if (!deltas.length) return undefined;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)];
}

export function mt5PeriodSeconds(timeframe: number): number {
  const map: Record<number, number> = {
    16385: 3600,
    16386: 7200,
    16387: 10800,
    16388: 14400,
    16390: 86400,
    16408: 604800,
  };
  if (map[timeframe]) return map[timeframe];
  if (timeframe >= 1 && timeframe <= 1440) return timeframe * 60;
  return 300;
}

/** When history spacing disagrees with the requested TF, trust the bars on the chart. */
export function reconcileChartTimeframe(requestedTf: number, bars: PriceBar[]): number {
  const inferred = inferBarPeriodSeconds(bars);
  if (!inferred) return requestedTf;
  const requestedSec = mt5PeriodSeconds(requestedTf);
  if (Math.abs(inferred - requestedSec) <= Math.max(30, requestedSec * 0.2)) return requestedTf;
  const minuteBased = Math.round(inferred / 60);
  if (minuteBased >= 1 && minuteBased <= 1440 && Math.abs(inferred - minuteBased * 60) <= 90) {
    return minuteBased;
  }
  const enumMap: Array<[number, number]> = [
    [3600, SMC_TF.H1],
    [14400, SMC_TF.H4],
    [86400, 16390],
  ];
  for (const [sec, tf] of enumMap) {
    if (Math.abs(inferred - sec) <= sec * 0.15) return tf;
  }
  return requestedTf;
}

export function pickSmcDisplayBars(set: SmcBarSet, timeframe: number, loaded?: PriceBar[]): PriceBar[] {
  if (timeframe === 1) {
    if (loaded?.length) return loaded;
    return set.m5;
  }
  if (timeframe === SMC_TF.M5) return set.m5.length ? set.m5 : loaded ?? set.m5;
  if (timeframe === SMC_TF.M15) return set.m15.length ? set.m15 : loaded ?? set.m15;
  if (timeframe === SMC_TF.H1) return set.h1.length ? set.h1 : loaded ?? set.h1;
  if (timeframe === SMC_TF.H4) return set.h4.length ? set.h4 : loaded ?? set.h4;
  if (loaded?.length) return loaded;
  return set.m15;
}

export function pickSweepDisplayBars(set: SweepBarSet, timeframe: number, loaded?: PriceBar[]): PriceBar[] {
  if (timeframe === 1 && loaded?.length) return loaded;
  const mode = resolveLiquiditySweepMode(timeframe);
  const fromSet = sweepBarsForMode(set, mode);
  if (fromSet.length) return fromSet;
  return loaded?.length ? loaded : set.m15;
}
