import { PipCalculationService } from '../candlestick-strategies/core/pip-calculation.service';
import { backtestTimeframeLabel, resolveBacktestRunPreset, type BacktestReport } from '../strategies/backtest-report';
import { getStrategyDefinition, VISIBLE_STRATEGY_IDS } from '../strategies/strategy-catalog';
import type { StrategyId } from '../strategies/strategy.types';
import { closedTrade, resultOf } from './performance-period';
import type { ForexPerformanceRow } from './strategy-performance.schema';

/** The backtest strategies (not candlestick) run on gold, which they were built for. */
export const ENGINE_SYMBOL = 'XAUUSD';
/** Days back from yesterday: three months. M5 and M1 history for a full year is not there on most MT5 servers. */
export const ENGINE_DAYS = 91;
/** Raise when the calculation changes, so the stored results are rebuilt. */
export const ENGINE_VERSION = 4;
/** Shown on the dashboard only: strategies not yet approved, and the challenge, whose lot size changes each day. */
export const DASHBOARD_ONLY: ReadonlySet<string> = new Set(['PDH_PDL_BREAKOUT_FVG', 'SMC_GOLD_CHALLENGE', 'ICHIMOKU_CLOUD', 'GOLD_EMA_40_75']);

export const ENGINE_STRATEGY_IDS: readonly StrategyId[] = VISIBLE_STRATEGY_IDS;

const pips = new PipCalculationService();
const round = (value: number) => Math.round(value * 100) / 100;

/** What a customer's backtest of this strategy uses: its own timeframe and its own default exit. */
export function engineRun(strategyId: StrategyId) {
  const preset = resolveBacktestRunPreset(strategyId);
  return { timeframe: backtestTimeframeLabel(preset.timeframe), exitMode: preset.defaultExit };
}

/** One result row from a backtest report. Points are price units, shown as pips like the candlestick rows. */
export function engineRow(strategyId: StrategyId, report: Pick<BacktestReport, 'summary' | 'trades'>): ForexPerformanceRow {
  const pipSize = pips.getPipSize(ENGINE_SYMBOL);
  const s = report.summary;
  // Report rows are newest first; the drawdown is measured in time order.
  const closed = report.trades.filter((trade) => trade.exit !== 'OPEN').slice().sort((a, b) => a.time - b.time);
  let equity = 0;
  let peak = 0;
  let drawdown = 0;
  for (const trade of closed) {
    equity += trade.netPoints;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  const real = report.trades.filter((trade) => trade.realistic && trade.realistic.exit !== 'OPEN').slice().sort((a, b) => a.time - b.time)
    .map((trade) => closedTrade(trade.time, trade.realistic!.netPoints / pipSize));
  return {
    strategyId,
    name: getStrategyDefinition(strategyId)?.name ?? strategyId,
    side: 'BOTH',
    symbol: ENGINE_SYMBOL,
    timeframe: engineRun(strategyId).timeframe,
    trades: s.signals,
    wins: s.wins,
    winRate: round(s.winRate),
    profitFactor: s.profitFactor === null ? null : round(s.profitFactor),
    netPips: round(s.netPoints / pipSize),
    maxDrawdownPips: round(drawdown / pipSize),
    ...(DASHBOARD_ONLY.has(strategyId) ? { dashboardOnly: true } : {}),
    ...(s.realistic ? { realistic: resultOf(real.map(([, value]) => value)), realClosed: real } : {}),
    closed: closed.map((trade) => closedTrade(trade.time, trade.netPoints / pipSize)),
  };
}
