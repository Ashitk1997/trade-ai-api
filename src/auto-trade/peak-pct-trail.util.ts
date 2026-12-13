import { stopWithMinProfitPeakFloor } from './min-profit-lock.util';
import { ManagedTradePlan, stopsValidForBroker } from './auto-trade-trailing.util';
import {
  ladderTrailStageFromPeak,
  normalizePeakTrailLockPct,
  peakFavorableFromMark,
  tightenStopLossFromHalfTrail,
} from '../strategies/half-profit-trail.util';

/** SL locks `peakLockPct` of the best wick high/low move from entry (e.g. 70). */
export function computePeakPctTrailUpdate(input: {
  side: 'BUY' | 'SELL';
  markPrice: number;
  plan: ManagedTradePlan;
  symbol?: string;
  peakLockPct?: number;
  minProfitLockPoints?: number;
  minProfitLockPeakPoints?: number;
}): { nextStage: 0 | 1 | 2 | 3; stopLoss: number; message: string } | null {
  const peakLockPct = normalizePeakTrailLockPct(input.peakLockPct, 70);
  const minLock = Math.max(0, input.minProfitLockPoints ?? 0);
  const minPeakBeforeLock =
    minLock > 0
      ? input.minProfitLockPeakPoints !== undefined && input.minProfitLockPeakPoints > 0
        ? input.minProfitLockPeakPoints
        : minLock
      : 0;

  const peakOnly = minLock <= 0;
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

  let stop = tightenStopLossFromHalfTrail({
    side: input.side,
    entry: input.plan.entryPrice,
    currentStop: input.plan.stopLoss,
    peakFavorable: peak,
    symbol: sym,
    peakLockPct,
  });

  let candidate = stop ?? input.plan.stopLoss;
  if (stop !== null) {
    candidate = stop;
  }

  if (!peakOnly) {
    candidate = stopWithMinProfitPeakFloor({
      side: input.side,
      entryPrice: input.plan.entryPrice,
      peakMfe,
      stopLoss: candidate,
      minLockPoints: minLock,
      minPeakBeforeLock: minPeakBeforeLock,
      symbol: sym,
    });
  }

  if (stop === null && peakOnly) return null;

  const improved =
    input.side === 'BUY'
      ? candidate > input.plan.stopLoss + 1e-9
      : candidate < input.plan.stopLoss - 1e-9;
  if (!improved) return null;
  if (!stopsValidForBroker(input.side, input.markPrice, candidate, undefined, sym)) return null;

  const tp3 = input.plan.takeProfit3 ?? input.plan.takeProfit2;
  const stage = ladderTrailStageFromPeak(
    input.side,
    peak,
    input.plan.takeProfit1,
    input.plan.takeProfit2,
    tp3,
  );
  const minNote = minLock > 0 ? ` · min book ${minLock} pt + % trail` : '';

  return {
    nextStage: Math.max(stage, stop !== null ? stage : 0) as 0 | 1 | 2 | 3,
    stopLoss: candidate,
    message: `Wick high trail SL @ ${candidate} · ${peakLockPct}% peak ${peak.toFixed(2)}${minNote}`,
  };
}