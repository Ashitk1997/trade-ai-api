import { priceDigits } from './chart-trade-levels.util';
import { ICHIMOKU_ID, scanIchimoku } from './ichimoku-cloud.strategy';
import { brokerServerOffsetSec } from './pd-fvg-fib-vp.strategy';
import { completedBars } from './smc/smc-detect';
import { inferBarPeriodSeconds } from './strategy-bar-timeframe.util';
import type { LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

/** Candles loaded for a live check: the cloud needs about 90, the rest lets an earlier trade be followed. */
export const ICHIMOKU_LIVE_BARS = 600;

export function roundIchimokuPrice(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

/** Closed candles, oldest first (MetaRPC candle times are broker server time; `realNowSec` is real time). */
export function closedIchimokuBars(bars: PriceBar[], realNowSec = Math.floor(Date.now() / 1000)): PriceBar[] {
  const sorted = [...bars].sort((a, b) => a.time - b.time);
  const period = inferBarPeriodSeconds(sorted);
  return period ? completedBars(sorted, period, realNowSec + brokerServerOffsetSec(sorted)) : [];
}

/** BUY or SELL only when the newest closed candle is the entry candle: the same scan as the backtest. */
export function evaluateIchimokuLive(input: {
  symbol: string; params: StrategyParams; bars: PriceBar[]; nowSec?: number;
}): LiveSignalEvaluation {
  const closed = closedIchimokuBars(input.bars, input.nowSec);
  const last = closed.at(-1);
  if (!last) return { signal: 'HOLD', note: 'Ichimoku Cloud is waiting for candles.' };
  const { trades, note } = scanIchimoku(closed, input.params);
  const trade = trades.at(-1);
  if (!trade || trade.time !== last.time) return { signal: 'HOLD', note };
  return {
    signal: trade.side,
    alertKey: `${ICHIMOKU_ID}:${trade.time}:${trade.side}`,
    note,
    setupEntryTime: trade.time,
    entryPrice: roundIchimokuPrice(input.symbol, trade.entry),
    stopLoss: roundIchimokuPrice(input.symbol, trade.stopLoss),
  };
}
