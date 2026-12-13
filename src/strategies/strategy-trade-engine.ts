import {
  applyBacktestRunOptions,
  BacktestExitMode,
  collectSetups,
  resolveBacktestRunPreset,
  simulateTradesFromSetups as simulateTradesInternal,
  strategyUsesLadderExits,
} from './backtest-report';
import { PriceBar, StrategyId, StrategyParams } from './strategy.types';
import { SmcBarSet } from './smc/smc.types';
import { SweepBarSet } from './liquidity-sweep.strategy';
import { BacktestTrade } from './strategy.types';
import type { BacktestProfitProtection } from './profit-protection-backtest';

export type { StrategyTradeSetup } from './backtest-report';

const LEGACY_BAR_STRATEGIES = new Set<StrategyId>(['AI_MOMENTUM', 'EMA_CROSS', 'RSI_REVERSION']);

export function usesUnifiedTradeEngine(strategyId: StrategyId): boolean {
  return !LEGACY_BAR_STRATEGIES.has(strategyId);
}

export function collectStrategySetups(input: {
  strategyId: StrategyId;
  symbol: string;
  params: StrategyParams;
  timeframe: number;
  bars: PriceBar[];
  barsM15?: PriceBar[];
  smcBars?: SmcBarSet;
  sweepBars?: SweepBarSet;
  goldScalpBars?: import('./gold-scalping.strategy').GoldScalpBarSet;
  goldScalpH1Bars?: import('./gold-scalping-h1.strategy').GoldScalpH1BarSet;
  goldScalpM5Bars?: import('./gold-scalping-m5.strategy').GoldScalpM5BarSet;
  mtfTrendBars?: import('./mtf-trend-following.strategy').MtfTrendBarSet;
  xauusdMrpcScalpBars?: import('./xauusd-mrpc-scalp/xauusd-mrpc-scalp.types').XauusdMrpcScalpBarSet;
  d1Bars?: PriceBar[];
  bothTimeframes?: boolean;
  fromSec?: number;
}) {
  const preset = applyBacktestRunOptions(resolveBacktestRunPreset(input.strategyId), {
    timeframe: input.timeframe,
    bothTimeframes: input.bothTimeframes ?? false,
  });
  return collectSetups({
    preset,
    symbol: input.symbol,
    params: input.params,
    bars: input.bars,
    barsM15: input.barsM15,
    smcBars: input.smcBars,
    sweepBars: input.sweepBars,
    goldScalpBars: input.goldScalpBars,
    goldScalpH1Bars: input.goldScalpH1Bars,
    goldScalpM5Bars: input.goldScalpM5Bars,
    mtfTrendBars: input.mtfTrendBars,
    xauusdMrpcScalpBars: input.xauusdMrpcScalpBars,
    d1Bars: input.d1Bars,
    fromSec: input.fromSec ?? 0,
  });
}

/** Default exit simulation for chart headline P&L (matches backtest defaults). */
export function chartExitMode(strategyId: StrategyId): BacktestExitMode | 'LADDER' {
  if (strategyUsesLadderExits(strategyId)) return 'LADDER';
  return resolveBacktestRunPreset(strategyId).defaultExit;
}

export function simulateStrategyTrades(input: {
  strategyId: StrategyId;
  symbol: string;
  params: StrategyParams;
  timeframe: number;
  bars: PriceBar[];
  barsM15?: PriceBar[];
  smcBars?: SmcBarSet;
  sweepBars?: SweepBarSet;
  goldScalpBars?: import('./gold-scalping.strategy').GoldScalpBarSet;
  goldScalpH1Bars?: import('./gold-scalping-h1.strategy').GoldScalpH1BarSet;
  goldScalpM5Bars?: import('./gold-scalping-m5.strategy').GoldScalpM5BarSet;
  mtfTrendBars?: import('./mtf-trend-following.strategy').MtfTrendBarSet;
  xauusdMrpcScalpBars?: import('./xauusd-mrpc-scalp/xauusd-mrpc-scalp.types').XauusdMrpcScalpBarSet;
  d1Bars?: PriceBar[];
  bothTimeframes?: boolean;
  fromSec?: number;
  exitMode?: BacktestExitMode | 'LADDER';
  profitProtection?: BacktestProfitProtection;
  lots?: number;
}): BacktestTrade[] {
  const exitMode = input.exitMode ?? chartExitMode(input.strategyId);
  const setups = collectStrategySetups(input);
  return simulateTradesInternal(input.strategyId, setups, exitMode, input.params,
    input.profitProtection ? { settings: input.profitProtection, lots: input.lots ?? 0.01 } : undefined);
}
