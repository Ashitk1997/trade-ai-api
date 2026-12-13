import { priceDisplayDigits } from '../candlestick-strategies/core/pip-calculation.util';
import { capStopLossPointsDistance } from './stop-loss-cap.util';
import { StrategyParams } from './strategy.types';

export function priceDigits(symbol: string): number {
  return priceDisplayDigits(symbol);
}

function roundPrice(symbol: string, value: number): number {
  const digits = priceDigits(symbol);
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function buildTradeLevels(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  params: StrategyParams,
): { entry: number; stopLoss: number; takeProfit1: number; takeProfit2: number; takeProfit3?: number } {
  const slPts = capStopLossPointsDistance(params.stopLossPoints ?? 10);
  const tp1Pts = params.takeProfitPoints ?? 10;
  const tp2Pts = params.takeProfit2Points ?? tp1Pts * 2;
  const tp3Pts = params.takeProfit3Points ?? tp2Pts + tp1Pts;
  const entryPx = roundPrice(symbol, entry);

  if (side === 'BUY') {
    return {
      entry: entryPx,
      stopLoss: roundPrice(symbol, entryPx - slPts),
      takeProfit1: roundPrice(symbol, entryPx + tp1Pts),
      takeProfit2: roundPrice(symbol, entryPx + tp2Pts),
      takeProfit3: roundPrice(symbol, entryPx + tp3Pts),
    };
  }
  return {
    entry: entryPx,
    stopLoss: roundPrice(symbol, entryPx + slPts),
    takeProfit1: roundPrice(symbol, entryPx - tp1Pts),
    takeProfit2: roundPrice(symbol, entryPx - tp2Pts),
    takeProfit3: roundPrice(symbol, entryPx - tp3Pts),
  };
}
