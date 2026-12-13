import { roundPrice } from '../auto-trade/auto-trade-risk.util';
import { stopsValidForBroker } from '../auto-trade/auto-trade-trailing.util';
import { peakFavorableFromMark } from '../strategies/half-profit-trail.util';

/**
 * Entry-based step trail for TG auto-trade:
 * every `trailStartPoints` peak MFE → SL moves to entry ± (steps × trailStepPoints).
 * Example BUY entry 4000, start 20, step 5: at peak 4025 (+25) SL = 4005; at 4040 → 4010.
 */
export function computeTgEntryStepTrailStop(input: {
  side: 'BUY' | 'SELL';
  entryPrice: number;
  markPrice: number;
  currentStopLoss: number;
  trailStartPoints: number;
  trailStepPoints: number;
  maxFavorablePrice?: number;
  symbol: string;
}): {
  stopLoss: number;
  maxFavorablePrice: number;
  trailStepsApplied: number;
} | null {
  const trigger = Math.max(0.01, input.trailStartPoints);
  const step = Math.max(0.01, input.trailStepPoints);
  if (!(input.entryPrice > 0 && input.markPrice > 0 && input.currentStopLoss > 0)) return null;

  const peak = peakFavorableFromMark(
    input.side,
    input.maxFavorablePrice ?? input.entryPrice,
    input.markPrice,
  );
  const peakMfe =
    input.side === 'BUY' ? peak - input.entryPrice : input.entryPrice - peak;
  const steps = peakMfe + 1e-9 >= trigger ? Math.floor(peakMfe / trigger) : 0;
  if (steps < 1) return null;

  const desired =
    input.side === 'BUY'
      ? roundPrice(input.symbol, input.entryPrice + steps * step)
      : roundPrice(input.symbol, input.entryPrice - steps * step);

  const improved =
    input.side === 'BUY'
      ? desired > input.currentStopLoss + 1e-9
      : desired < input.currentStopLoss - 1e-9;
  if (!improved) return null;

  if (!stopsValidForBroker(input.side, input.markPrice, desired, undefined, input.symbol)) {
    return null;
  }

  return { stopLoss: desired, maxFavorablePrice: peak, trailStepsApplied: steps };
}