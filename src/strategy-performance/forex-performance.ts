import { runCandlestickStrategyBacktest } from '../candlestick-strategies/candlestick-backtest.engine';
import { CANDLESTICK_STRATEGY_CATALOG } from '../candlestick-strategies/candlestick-strategy.catalog';
import { PipCalculationService } from '../candlestick-strategies/core/pip-calculation.service';
import { barTimeToUtc } from '../strategies/bar-time.util';
import type { PriceBar } from '../strategies/strategy.types';
import { candlestickRealisticPoints } from '../candlestick-strategies/candlestick-realistic';
import { type CandleSeries, isGold, REALISTIC_GOLD_SPREAD } from '../strategies/realistic-exit';
import { closedTrade, resultOf } from './performance-period';
import type { ForexPerformanceRow } from './strategy-performance.schema';

export const FOREX_SYMBOLS = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY'] as const;
export const FOREX_TIMEFRAME = '1H';
/** Raise when the calculation changes, so the stored results are rebuilt. */
export const FOREX_VERSION = 4;
/** About one year of hourly forex candles (24 hours, 5 days a week). */
export const YEAR_OF_HOURS = 6_300;
const pips = new PipCalculationService();
const round = (value: number) => Math.round(value * 100) / 100;

/** Every candlestick strategy on one symbol, with the default settings a new customer starts with. */
export function forexRows(symbol: string, bars: PriceBar[], finer: CandleSeries[] = [], brokerSpread = 0): ForexPerformanceRow[] {
  const pipSize = pips.getPipSize(symbol);
  const toUtc = barTimeToUtc(bars);
  return CANDLESTICK_STRATEGY_CATALOG.map((meta) => {
    const { trades, report } = runCandlestickStrategyBacktest(meta.id, symbol, bars, { timeframe: FOREX_TIMEFRAME });
    const closed = trades.filter((t) => t.outcome === 'TP_HIT' || t.outcome === 'SL_HIT' || t.outcome === 'AMBIGUOUS');
    const real = candlestickRealisticPoints(symbol, closed, bars, finer, {
      periodSec: 3_600, lots: 0.01, spread: isGold(symbol) ? REALISTIC_GOLD_SPREAD : brokerSpread,
    }).map(({ trade, points }) => closedTrade(toUtc(trade.entryTime), points / pipSize));
    return {
      strategyId: meta.id,
      name: meta.name,
      side: meta.direction,
      symbol,
      timeframe: FOREX_TIMEFRAME,
      trades: report.totalTrades,
      wins: report.wins,
      winRate: round(report.winRate * 100),
      profitFactor: report.profitFactor === null ? null : round(report.profitFactor),
      netPips: round(report.netProfit / pipSize),
      maxDrawdownPips: round(report.maxDrawdown / pipSize),
      outcomes: {
        target: closed.filter((t) => t.outcome === 'TP_HIT').length,
        stop: closed.filter((t) => t.outcome === 'SL_HIT').length,
        both: closed.filter((t) => t.outcome === 'AMBIGUOUS').length,
        flat: closed.filter((t) => t.grossPoints === 0).length,
      },
      realistic: resultOf(real.map(([, value]) => value)),
      realClosed: real,
      closed: closed.map((t) => closedTrade(toUtc(t.entryTime), t.grossPoints / pipSize)),
    };
  });
}
