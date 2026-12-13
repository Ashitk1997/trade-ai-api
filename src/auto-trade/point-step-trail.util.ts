import {
  minProfitLockImprovedStop,
  minProfitPeakFloorApplies,
  retraceMinProfitLockApplies,
  stopWithMinProfitPeakFloor,
  stopWithRetraceMinProfitLock,
} from './min-profit-lock.util';
import { roundPrice } from './auto-trade-risk.util';
import { ManagedTradePlan, stopsValidForBroker } from './auto-trade-trailing.util';
import { peakFavorableFromMark } from '../strategies/half-profit-trail.util';

/**
 * Every `triggerPoints` favorable move from entry → SL ratchets by another `stepPoints`
 * from the opening stop (baseline). Repeats at 2×, 3× trigger, etc.
 * Min profit book: after peak ≥ minPeakBeforeLock, on retrace lock SL at entry ± minLockPoints.
 */
export function computePointStepTrailUpdate(input: {
  side: 'BUY' | 'SELL';
  markPrice: number;
  plan: ManagedTradePlan;
  triggerPoints: number;
  stepPoints: number;
  symbol: string;
  minProfitLockPoints?: number;
  minProfitLockPeakPoints?: number;
}): { stopLoss: number; message: string; trailStepsApplied: number; nextStage: 0 | 1 | 2 | 3 } | null {
  const trigger = Math.max(0.01, input.triggerPoints);
  const step = Math.max(0.01, input.stepPoints);
  const minLock = Math.max(0, input.minProfitLockPoints ?? 0);
  const minPeakBeforeLock =
    minLock > 0
      ? input.minProfitLockPeakPoints !== undefined && input.minProfitLockPeakPoints > 0
        ? input.minProfitLockPeakPoints
        : minLock
      : 0;
  const baseline = input.plan.baselineStopLoss ?? input.plan.stopLoss;
  const peak = peakFavorableFromMark(
    input.side,
    input.plan.maxFavorablePrice ?? input.plan.entryPrice,
    input.markPrice,
  );
  const peakMfe = input.side === 'BUY' ? peak - input.plan.entryPrice : input.plan.entryPrice - peak;
  const currentMfe =
    input.side === 'BUY' ? input.markPrice - input.plan.entryPrice : input.plan.entryPrice - input.markPrice;

  const applied = input.plan.trailStepsApplied ?? 0;
  const steps = peakMfe + 1e-9 >= trigger ? Math.floor(peakMfe / trigger) : 0;
  const stepAdvance = steps >= 1 && steps > applied;

  let candidate = input.plan.stopLoss;
  let trailStepsApplied = applied;
  if (stepAdvance) {
    trailStepsApplied = steps;
    candidate =
      input.side === 'BUY'
        ? roundPrice(input.symbol, baseline + steps * step)
        : roundPrice(input.symbol, baseline - steps * step);
  }

  candidate = stopWithMinProfitPeakFloor({
    side: input.side,
    entryPrice: input.plan.entryPrice,
    peakMfe,
    stopLoss: candidate,
    minLockPoints: minLock,
    minPeakBeforeLock: minPeakBeforeLock,
    symbol: input.symbol,
  });

  const retraceLock = minProfitPeakFloorApplies({
    peakMfe,
    minLockPoints: minLock,
    minPeakBeforeLock: minPeakBeforeLock,
  });

  const newSl = minProfitLockImprovedStop({
    side: input.side,
    markPrice: input.markPrice,
    entryPrice: input.plan.entryPrice,
    peakMfe,
    currentMfe,
    currentStop: input.plan.stopLoss,
    candidateStop: candidate,
    minLockPoints: minLock,
    minPeakBeforeLock: minPeakBeforeLock,
    symbol: input.symbol,
  });

  if (stepAdvance && newSl === null) {
    const stepOnly =
      input.side === 'BUY'
        ? candidate > input.plan.stopLoss + 1e-9
        : candidate < input.plan.stopLoss - 1e-9;
    if (
      stepOnly
      && stopsValidForBroker(input.side, input.markPrice, candidate, undefined, input.symbol)
    ) {
      return {
        stopLoss: candidate,
        trailStepsApplied,
        nextStage: Math.min(3, steps) as 0 | 1 | 2 | 3,
        message: `Step trail SL @ ${candidate} · ${trailStepsApplied}×${step} pts (every ${trigger} pts peak MFE, peak ${peak.toFixed(2)})`,
      };
    }
    return null;
  }

  if (newSl === null) return null;
  if (!stopsValidForBroker(input.side, input.markPrice, newSl, undefined, input.symbol)) return null;

  if (!stepAdvance && !retraceLock) return null;

  const lockNote = retraceLock ? ` · retrace book ${minLock} pt` : '';
  const stepNote = stepAdvance
    ? `${trailStepsApplied}×${step} pts (every ${trigger} pts peak MFE, `
    : retraceLock
      ? `retrace lock ${minLock} pt after peak ≥${minPeakBeforeLock || minLock} (`
      : '';

  return {
    stopLoss: newSl,
    trailStepsApplied,
    nextStage: (stepAdvance ? Math.min(3, steps) : 1) as 0 | 1 | 2 | 3,
    message: `${stepAdvance ? 'Step trail' : 'Retrace book'} SL @ ${newSl} · ${stepNote}peak ${peak.toFixed(2)}, mark ${input.markPrice.toFixed(2)})${lockNote}`,
  };
}