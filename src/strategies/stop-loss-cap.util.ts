import { priceDigits } from './chart-trade-levels.util';

/** Default max SL (pts) when session/strategy does not set one. */
export const GLOBAL_MAX_STOP_LOSS_POINTS = 10;

/** Upper bound aligned with auto-trade session schema. */
export const MAX_STOP_LOSS_POINTS_CEILING = 5000;

function roundPrice(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

export function resolveMaxStopLossPoints(points?: number): number {
  if (points !== undefined && Number.isFinite(points) && points > 0) {
    return Math.min(points, MAX_STOP_LOSS_POINTS_CEILING);
  }
  return GLOBAL_MAX_STOP_LOSS_POINTS;
}

export function capStopLossPointsDistance(points: number): number {
  if (!(points > 0) || !Number.isFinite(points)) return GLOBAL_MAX_STOP_LOSS_POINTS;
  return Math.min(points, MAX_STOP_LOSS_POINTS_CEILING);
}

export function applyGlobalMaxStopLoss(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  stopLoss: number,
  maxPoints?: number,
): number {
  if (!(entry > 0) || !(stopLoss > 0) || !Number.isFinite(stopLoss)) return stopLoss;
  const cap = resolveMaxStopLossPoints(maxPoints);
  const distance = Math.abs(entry - stopLoss);
  if (distance <= cap + 1e-9) return stopLoss;
  return side === 'BUY'
    ? roundPrice(symbol, entry - cap)
    : roundPrice(symbol, entry + cap);
}
