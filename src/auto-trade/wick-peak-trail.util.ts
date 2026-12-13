import { stopWithRetraceMinProfitLock } from './min-profit-lock.util';
import { roundPrice } from './auto-trade-risk.util';
import { ManagedTradePlan, stopsValidForBroker } from './auto-trade-trailing.util';
import {
  ladderTrailStageFromPeak,
  peakFavorableFromMark,
} from '../strategies/half-profit-trail.util';

/** Live trail: new wick high/low (tracked peak) → SL sits `buffer` pts behind that peak. */
export function computeWickPeakTrailUpdate(input: {
  side: 'BUY' | 'SELL';
  markPrice: number;
  plan: ManagedTradePlan;
  trailBufferPoints: number;
  symbol?: string;
  minProfitLockPoints?: number;
  minProfitLockPeakPoints?: number;
}): { nextStage: 0 | 1 | 2 | 3; stopLoss: number; message: string } | null {
  const buffer = Math.max(0.01, input.trailBufferPoints);
  const minLock = Math.max(0, input.minProfitLockPoints ?? 0);
  const minPeakBeforeLock = Math.max(0, input.minProfitLockPeakPoints ?? 0);
  const sym = input.symbol ?? 'XAUUSD';
  const peak = peakFavorableFromMark(
    input.side,
    input.plan.maxFavorablePrice ?? input.plan.entryPrice,
    input.markPrice,
  );
  const peakMfe =
    input.side === 'BUY' ? peak - input.plan.entryPrice : input.plan.entryPrice - peak;
  const currentMfe =
    input.side === 'BUY' ? input.markPrice - input.plan.entryPrice : input.plan.entryPrice - input.markPrice;

  let candidate = input.plan.stopLoss;
  let wickMoved = false;
  if (peakMfe + 1e-9 > 0) {
    const wickStop =
      input.side === 'BUY' ? roundPrice(sym, peak - buffer) : roundPrice(sym, peak + buffer);
    const wickBetter =
      input.side === 'BUY'
        ? wickStop > input.plan.stopLoss + 1e-9
        : wickStop < input.plan.stopLoss - 1e-9;
    if (
      wickBetter
      && stopsValidForBroker(input.side, input.markPrice, wickStop, undefined, sym)
    ) {
      candidate = wickStop;
      wickMoved = true;
    }
  }

  candidate = stopWithRetraceMinProfitLock({
    side: input.side,
    entryPrice: input.plan.entryPrice,
    peakMfe,
    currentMfe,
    stopLoss: candidate,
    minLockPoints: minLock,
    minPeakBeforeLock: minPeakBeforeLock,
    symbol: sym,
  });

  const improved =
    input.side === 'BUY'
      ? candidate > input.plan.stopLoss + 1e-9
      : candidate < input.plan.stopLoss - 1e-9;
  if (!improved) return null;
  if (!stopsValidForBroker(input.side, input.markPrice, candidate, undefined, sym)) return null;

  const retraceOnly = !wickMoved && minLock > 0;
  const tp3 = input.plan.takeProfit3 ?? input.plan.takeProfit2;
  const stage = ladderTrailStageFromPeak(
    input.side,
    peak,
    input.plan.takeProfit1,
    input.plan.takeProfit2,
    tp3,
  );
  return {
    nextStage: Math.max(stage, wickMoved ? 1 : 0) as 0 | 1 | 2 | 3,
    stopLoss: candidate,
    message: retraceOnly
      ? `Retrace book SL @ ${candidate} · min ${minLock} pt (peak ${peak.toFixed(2)}, mark ${input.markPrice.toFixed(2)})`
      : `Wick peak trail SL @ ${candidate} · ${buffer} pts below peak ${peak.toFixed(2)}`,
  };
}