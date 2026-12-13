import { roundPrice } from '../auto-trade/auto-trade-risk.util';

export type TgExitKind = 'TP1' | 'TP2' | 'TP3' | 'SL' | 'MANUAL';

const DEFAULT_TOLERANCE = 1.5;

function near(symbol: string, a: number, b: number, tolerance = DEFAULT_TOLERANCE): boolean {
  const t = Math.max(0.01, tolerance);
  return Math.abs(roundPrice(symbol, a) - roundPrice(symbol, b)) <= t;
}

export function classifyTgPositionExit(input: {
  symbol: string;
  side: 'BUY' | 'SELL';
  closePrice: number;
  stopLoss: number;
  targets: Array<{ target: number; price: number }>;
}): TgExitKind {
  const { closePrice, stopLoss, targets, symbol } = input;
  const sorted = [...targets].sort((a, b) => a.target - b.target);
  for (const row of sorted) {
    if (row.target >= 1 && row.target <= 3 && near(symbol, closePrice, row.price)) {
      return `TP${row.target}` as TgExitKind;
    }
  }
  if (stopLoss > 0 && near(symbol, closePrice, stopLoss)) {
    return 'SL';
  }
  return 'MANUAL';
}

export function targetLevelHit(
  side: 'BUY' | 'SELL',
  mark: number,
  targetPrice: number,
): boolean {
  return side === 'BUY' ? mark >= targetPrice : mark <= targetPrice;
}