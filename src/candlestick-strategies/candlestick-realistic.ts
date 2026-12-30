import { pointsToUsd } from '../strategies/points-to-usd.util';
import { type CandleSeries, realisticExit, realisticSummary, type RealisticSummary, seriesFor } from '../strategies/realistic-exit';
import type { PriceBar } from '../strategies/strategy.types';
import type { CandlestickBacktestTrade } from './candlestick-backtest.engine';

const WHOLE = 1e5;

/** Result in points of each trade that ended, by its place in `trades`: followed on the smallest candles, after the spread. */
export function candlestickRealisticPoints(
  symbol: string, trades: CandlestickBacktestTrade[], bars: PriceBar[], finer: CandleSeries[],
  options: { periodSec: number; spread: number; lots: number; slTrail?: boolean },
): Array<{ trade: CandlestickBacktestTrade; points: number }> {
  return trades.flatMap((trade) => {
    const candleEnd = trade.entryTime + options.periodSec;
    const end = realisticExit({
      symbol, side: trade.side, entry: trade.entryPrice, stopLoss: trade.stopLoss, start: trade.entryTime, touchUntil: candleEnd,
      target: trade.takeProfit, tp1: trade.takeProfit, trail: options.slTrail ? 'STEP' : 'NONE', trailFrom: candleEnd, lots: options.lots,
    }, seriesFor(trade.entryTime, finer, bars));
    return end.exit === 'OPEN' ? [] : [{ trade, points: end.points - options.spread }];
  });
}

export function candlestickRealistic(...input: Parameters<typeof candlestickRealisticPoints>): RealisticSummary {
  const [symbol, , , , { lots }] = input;
  return realisticSummary(candlestickRealisticPoints(...input).map(({ trade, points }) => ({
    netPoints: points, pnlUsd: pointsToUsd(symbol, points, lots, trade.entryPrice) ?? 0, pnlInr: 0,
  })), (value) => Math.round(value * WHOLE) / WHOLE);
}
