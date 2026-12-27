import { priceDigits } from './chart-trade-levels.util';
import { MT5_TF } from './mt5-timeframes';
import { completedBars, detectSweeps, detectSwings } from './smc/smc-detect';
import { LiquiditySweep, SMC_PERIOD_SEC } from './smc/smc.types';
import { BacktestTrade, LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

export const MT5_TIMEFRAME_D1 = MT5_TF.D1;

export interface SweepBarSet {
  m5: PriceBar[];
  m15: PriceBar[];
  h1: PriceBar[];
  d1: PriceBar[];
}

export type LiquiditySweepMode = 'M5' | 'M15' | 'H1' | 'D1';

const SWEEP_PERIOD_SEC: Record<LiquiditySweepMode, number> = {
  M5: SMC_PERIOD_SEC.M5,
  M15: SMC_PERIOD_SEC.M15,
  H1: SMC_PERIOD_SEC.H1,
  D1: 86_400,
};

/** Minimum bars after a setup before another entry (same TF). */
const SETUP_COOLDOWN_BARS: Record<LiquiditySweepMode, number> = {
  M5: 48,
  M15: 20,
  H1: 5,
  D1: 2,
};

/** Built into the strategy — not overridden from the lab risk form. */
export const SWEEP_STRATEGY_EXITS: Record<LiquiditySweepMode, { minSlPoints: number; tp1: number; tp2: number }> = {
  M5: { minSlPoints: 6, tp1: 6, tp2: 10 },
  M15: { minSlPoints: 8, tp1: 10, tp2: 15 },
  H1: { minSlPoints: 10, tp1: 22, tp2: 40 },
  D1: { minSlPoints: 12, tp1: 35, tp2: 60 },
};

export function resolveLiquiditySweepMode(timeframe: number): LiquiditySweepMode {
  if (timeframe === 16385) return 'H1';
  // Sessions saved before the D1 fix stored 16390 (H6) for "D1"; sweeps have no H6 mode, so keep them on daily.
  if (timeframe === MT5_TIMEFRAME_D1 || timeframe === MT5_TF.H6) return 'D1';
  if (timeframe === 5) return 'M5';
  return 'M15';
}

export interface LiquiditySweepSetup {
  side: 'BUY' | 'SELL';
  time: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  timeframe: LiquiditySweepMode;
  sweep: LiquiditySweep;
  reason: string;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

function swingDetectParams(params: StrategyParams) {
  return {
    swingLeft: Math.max(1, Math.floor(params.swingLeft ?? 5)),
    swingRight: Math.max(1, Math.floor(params.swingRight ?? 5)),
    tickSize: params.tickSize ?? 0.01,
    slBufferTicks: Math.max(0, Math.floor(params.slBufferTicks ?? 5)),
    minSweepPenetrationPoints: Math.max(0.5, params.minSweepPenetrationPoints ?? 2),
    minReclaimPoints: Math.max(0.3, params.minReclaimPoints ?? 1.5),
    minWickBodyRatio: Math.max(1, params.minWickBodyRatio ?? 1.35),
  };
}

function isConfirmedSweepCandle(
  bar: PriceBar,
  sweep: LiquiditySweep,
  side: 'BUY' | 'SELL',
  params: StrategyParams,
): boolean {
  const { minSweepPenetrationPoints, minReclaimPoints, minWickBodyRatio } = swingDetectParams(params);
  const body = Math.abs(bar.close - bar.open);
  if (body < (params.tickSize ?? 0.01)) return false;

  if (sweep.direction === 'SELL_SIDE' && side === 'BUY') {
    const penetration = sweep.level - bar.low;
    const reclaim = bar.close - sweep.level;
    const lowerWick = Math.min(bar.open, bar.close) - bar.low;
    if (penetration < minSweepPenetrationPoints || reclaim < minReclaimPoints) return false;
    if (bar.close <= bar.open) return false;
    if (lowerWick < body * minWickBodyRatio) return false;
    return bar.close > sweep.level;
  }

  if (sweep.direction === 'BUY_SIDE' && side === 'SELL') {
    const penetration = bar.high - sweep.level;
    const reclaim = sweep.level - bar.close;
    const upperWick = bar.high - Math.max(bar.open, bar.close);
    if (penetration < minSweepPenetrationPoints || reclaim < minReclaimPoints) return false;
    if (bar.close >= bar.open) return false;
    if (upperWick < body * minWickBodyRatio) return false;
    return bar.close < sweep.level;
  }

  return false;
}

function structuralStop(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  extreme: number,
  tickSize: number,
  bufferTicks: number,
  minSlPoints: number,
): number {
  const buffer = bufferTicks * tickSize;
  const structural = side === 'BUY' ? extreme - buffer : extreme + buffer;
  const minStop = side === 'BUY' ? entry - minSlPoints : entry + minSlPoints;
  const stop = side === 'BUY' ? Math.min(structural, minStop) : Math.max(structural, minStop);
  return roundPx(symbol, stop);
}

function exitPointsFor(mode: LiquiditySweepMode, params: StrategyParams) {
  const base = SWEEP_STRATEGY_EXITS[mode];
  return {
    minSlPoints: Math.max(base.minSlPoints, params.stopLossPoints ?? base.minSlPoints),
    tp1: params.takeProfitPoints ?? base.tp1,
    tp2: params.takeProfit2Points ?? base.tp2,
  };
}

function targetsFor(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  mode: LiquiditySweepMode,
  params: StrategyParams,
) {
  const { tp1, tp2 } = exitPointsFor(mode, params);
  if (side === 'BUY') {
    return {
      takeProfit1: roundPx(symbol, entry + tp1),
      takeProfit2: roundPx(symbol, entry + tp2),
    };
  }
  return {
    takeProfit1: roundPx(symbol, entry - tp1),
    takeProfit2: roundPx(symbol, entry - tp2),
  };
}

function buildSetupFromSweep(
  symbol: string,
  side: 'BUY' | 'SELL',
  bars: PriceBar[],
  sweep: LiquiditySweep,
  mode: LiquiditySweepMode,
  params: StrategyParams,
): LiquiditySweepSetup | undefined {
  const bar = bars[sweep.barIndex];
  if (!bar) return undefined;
  if (!isConfirmedSweepCandle(bar, sweep, side, params)) return undefined;
  const { tickSize, slBufferTicks } = swingDetectParams(params);
  const { minSlPoints } = exitPointsFor(mode, params);
  const entryPrice = roundPx(symbol, bar.close);
  const stopLoss = structuralStop(symbol, side, entryPrice, sweep.extreme, tickSize, slBufferTicks, minSlPoints);
  const targets = targetsFor(symbol, side, entryPrice, mode, params);
  if (side === 'BUY' && stopLoss >= entryPrice) return undefined;
  if (side === 'SELL' && stopLoss <= entryPrice) return undefined;
  const dir = sweep.direction === 'SELL_SIDE' ? 'sell-side (lows)' : 'buy-side (highs)';
  return {
    side,
    time: bar.time,
    entryPrice,
    stopLoss,
    takeProfit1: targets.takeProfit1,
    takeProfit2: targets.takeProfit2,
    timeframe: mode,
    sweep,
    reason: `${mode} confirmed ${dir} sweep at ${sweep.level}, reclaim close ${entryPrice}, SL ${stopLoss} (wick), TP1 ${targets.takeProfit1}, TP2 ${targets.takeProfit2}.`,
  };
}

function biasFromSweep(sweep: LiquiditySweep): 'BUY' | 'SELL' {
  return sweep.direction === 'SELL_SIDE' ? 'BUY' : 'SELL';
}

function scanSingleTimeframe(
  bars: PriceBar[],
  periodSec: number,
  mode: LiquiditySweepMode,
  params: StrategyParams,
  symbol: string,
): LiquiditySweepSetup[] {
  const { swingLeft, swingRight } = swingDetectParams(params);
  if (bars.length < swingLeft + swingRight + 5) return [];
  const swings = detectSwings(bars, periodSec, swingLeft, swingRight);
  const sweeps = detectSweeps(bars, swings, periodSec);
  const setups: LiquiditySweepSetup[] = [];
  const cooldownBars = SETUP_COOLDOWN_BARS[mode];
  let busyUntilBarIndex = -1;

  for (const sweep of sweeps) {
    if (sweep.barIndex <= busyUntilBarIndex) continue;
    const side = biasFromSweep(sweep);
    const setup = buildSetupFromSweep(symbol, side, bars, sweep, mode, params);
    if (!setup) continue;
    setups.push(setup);
    busyUntilBarIndex = sweep.barIndex + cooldownBars;
  }
  return setups;
}

/**
 * Timeframes only a backtest offers. The strategy has no targets of its own for them, so they take those of the
 * nearest mode.
 */
export function sweepBacktestMode(timeframe: number): LiquiditySweepMode {
  if (timeframe === 1) return 'M5';
  if (timeframe === MT5_TF.H4) return 'H1';
  return resolveLiquiditySweepMode(timeframe);
}

/** `chart`: candles of a timeframe that is not in `set` (backtest). */
export function scanLiquiditySweepSetups(
  set: SweepBarSet,
  params: StrategyParams,
  symbol = 'XAUUSD',
  mode: LiquiditySweepMode = 'M15',
  chart?: { bars: PriceBar[]; periodSec: number },
): LiquiditySweepSetup[] {
  const bars = chart?.bars ?? sweepBarsForMode(set, mode);
  return scanSingleTimeframe(bars, chart?.periodSec ?? SWEEP_PERIOD_SEC[mode], mode, params, symbol);
}

export function freshLiquiditySweepSetup(
  set: SweepBarSet,
  params: StrategyParams,
  symbol: string,
  mode: LiquiditySweepMode,
  nowSec: number,
): LiquiditySweepSetup | undefined {
  const period = SWEEP_PERIOD_SEC[mode];
  const closed = {
    m5: completedBars(set.m5, SMC_PERIOD_SEC.M5, nowSec),
    m15: completedBars(set.m15, SMC_PERIOD_SEC.M15, nowSec),
    h1: completedBars(set.h1, SMC_PERIOD_SEC.H1, nowSec),
    d1: completedBars(set.d1, SWEEP_PERIOD_SEC.D1, nowSec),
  };
  const setups = scanLiquiditySweepSetups(closed, params, symbol, mode);
  const lastTime = sweepBarsForMode(closed, mode).at(-1)?.time;
  if (!lastTime) return undefined;
  return setups.find((item) => item.time === lastTime);
}

export function evaluateLiquiditySweepLive(input: {
  symbol: string;
  params: StrategyParams;
  sweepBars: SweepBarSet;
  bid: number;
  ask: number;
  mode: LiquiditySweepMode;
  nowSec?: number;
}): LiveSignalEvaluation {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const setup = freshLiquiditySweepSetup(input.sweepBars, input.params, input.symbol, input.mode, nowSec);
  if (!setup) {
    return {
      signal: 'HOLD',
      note: `No fresh ${input.mode} liquidity sweep on the latest closed ${input.mode} candle.`,
    };
  }
  const entryPrice = roundPx(input.symbol, setup.side === 'BUY' ? input.ask : input.bid);
  const { tickSize, slBufferTicks } = swingDetectParams(input.params);
  const { minSlPoints } = exitPointsFor(input.mode, input.params);
  const stopLoss = structuralStop(
    input.symbol,
    setup.side,
    entryPrice,
    setup.sweep.extreme,
    tickSize,
    slBufferTicks,
    minSlPoints,
  );
  const targets = targetsFor(input.symbol, setup.side, entryPrice, input.mode, input.params);
  return {
    signal: setup.side,
    entryPrice,
    stopLoss,
    takeProfit: targets.takeProfit2,
    note: setup.reason.replace(String(setup.entryPrice), String(entryPrice)),
  };
}

export function simulateLiquiditySweepTrades(bars: PriceBar[], setups: LiquiditySweepSetup[]): BacktestTrade[] {
  const trades: BacktestTrade[] = [];
  for (const setup of setups) {
    let exitTime = setup.time;
    let exitPrice = setup.entryPrice;
    const start = bars.findIndex((bar) => bar.time > setup.time);
    for (let i = Math.max(start, 0); i < bars.length; i += 1) {
      if (bars[i].time <= setup.time) continue;
      const bar = bars[i];
      const stopHit = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
      const targetHit = setup.side === 'BUY' ? bar.high >= setup.takeProfit2 : bar.low <= setup.takeProfit2;
      if (stopHit || targetHit) {
        exitTime = bar.time;
        exitPrice = stopHit ? setup.stopLoss : setup.takeProfit2;
        break;
      }
    }
    if (exitPrice === setup.entryPrice && bars.length > 0) {
      const last = bars[bars.length - 1];
      exitTime = last.time;
      exitPrice = last.close;
    }
    const points = setup.side === 'BUY' ? exitPrice - setup.entryPrice : setup.entryPrice - exitPrice;
    trades.push({
      side: setup.side,
      entryTime: setup.time,
      entryPrice: setup.entryPrice,
      exitTime,
      exitPrice,
      points,
    });
  }
  return trades;
}

export async function loadSweepBarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
  nowSec = Math.floor(Date.now() / 1000),
  maxBars = 500,
): Promise<SweepBarSet> {
  const [m5, m15, h1, d1] = await Promise.all([
    load(5, maxBars),
    load(15, maxBars),
    load(16385, maxBars),
    load(MT5_TIMEFRAME_D1, maxBars),
  ]);
  return {
    m5: completedBars(m5, SMC_PERIOD_SEC.M5, nowSec),
    m15: completedBars(m15, SMC_PERIOD_SEC.M15, nowSec),
    h1: completedBars(h1, SMC_PERIOD_SEC.H1, nowSec),
    d1: completedBars(d1, SWEEP_PERIOD_SEC.D1, nowSec),
  };
}

export function sweepBarsForMode(set: SweepBarSet, mode: LiquiditySweepMode): PriceBar[] {
  if (mode === 'H1') return set.h1;
  if (mode === 'D1') return set.d1;
  if (mode === 'M5') return set.m5;
  return set.m15;
}
