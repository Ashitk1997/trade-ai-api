import { priceDisplayDigits } from '../candlestick-strategies/core/pip-calculation.util';

export function priceDigits(symbol: string): number {
  return priceDisplayDigits(symbol);
}

export function roundPrice(symbol: string, value: number): number {
  const digits = priceDigits(symbol);
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function buildExitPrices(input: {
  symbol: string;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLossPoints?: number;
  takeProfitPoints?: number;
}): { stopLoss?: number; takeProfit?: number } {
  const slPts = input.stopLossPoints ?? 0;
  const tpPts = input.takeProfitPoints ?? 0;
  if (input.side === 'BUY') {
    return {
      stopLoss: slPts > 0 ? roundPrice(input.symbol, input.entryPrice - slPts) : undefined,
      takeProfit: tpPts > 0 ? roundPrice(input.symbol, input.entryPrice + tpPts) : undefined,
    };
  }
  return {
    stopLoss: slPts > 0 ? roundPrice(input.symbol, input.entryPrice + slPts) : undefined,
    takeProfit: tpPts > 0 ? roundPrice(input.symbol, input.entryPrice - tpPts) : undefined,
  };
}

export function positionSideFromType(type: string | undefined): 'BUY' | 'SELL' {
  const normalized = (type ?? '').toUpperCase();
  if (normalized.includes('SELL')) return 'SELL';
  return 'BUY';
}

export function isOppositeSignal(positionSide: 'BUY' | 'SELL', signal: 'BUY' | 'SELL' | 'HOLD'): boolean {
  if (signal === 'HOLD') return false;
  return positionSide !== signal;
}
