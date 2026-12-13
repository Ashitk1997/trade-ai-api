import { roundPrice } from './auto-trade-risk.util';
import { stopsValidForBroker } from './auto-trade-trailing.util';

/** Peak MFE reached the floor and price has come off that peak (retrace). */
export function retraceMinProfitLockApplies(input: {
  peakMfe: number;
  currentMfe: number;
  minLockPoints: number;
  minPeakBeforeLock: number;
}): boolean {
  if (!(input.minLockPoints > 0)) return false;
  const peakGate = input.minPeakBeforeLock > 0 ? input.minPeakBeforeLock : input.minLockPoints;
  if (input.peakMfe + 1e-9 < peakGate) return false;
  return input.currentMfe + 1e-9 < input.peakMfe - 1e-9;
}

/** Peak MFE reached the gate → SL books at least minLock pts from entry (no retrace wait). */
export function minProfitPeakFloorApplies(input: {
  peakMfe: number;
  minLockPoints: number;
  minPeakBeforeLock: number;
}): boolean {
  if (!(input.minLockPoints > 0)) return false;
  const peakGate = input.minPeakBeforeLock > 0 ? input.minPeakBeforeLock : input.minLockPoints;
  return input.peakMfe + 1e-9 >= peakGate;
}

export function stopWithMinProfitPeakFloor(input: {
  side: 'BUY' | 'SELL';
  entryPrice: number;
  peakMfe: number;
  stopLoss: number;
  minLockPoints: number;
  minPeakBeforeLock: number;
  symbol: string;
}): number {
  if (!minProfitPeakFloorApplies(input)) return input.stopLoss;
  const floor =
    input.side === 'BUY'
      ? roundPrice(input.symbol, input.entryPrice + input.minLockPoints)
      : roundPrice(input.symbol, input.entryPrice - input.minLockPoints);
  return input.side === 'BUY' ? Math.max(input.stopLoss, floor) : Math.min(input.stopLoss, floor);
}

/** SL floor when price retraces off peak (stricter than peak floor alone). */
export function stopWithRetraceMinProfitLock(input: {
  side: 'BUY' | 'SELL';
  entryPrice: number;
  peakMfe: number;
  currentMfe: number;
  stopLoss: number;
  minLockPoints: number;
  minPeakBeforeLock: number;
  symbol: string;
}): number {
  return stopWithMinProfitPeakFloor({
    side: input.side,
    entryPrice: input.entryPrice,
    peakMfe: input.peakMfe,
    stopLoss: input.stopLoss,
    minLockPoints: input.minLockPoints,
    minPeakBeforeLock: input.minPeakBeforeLock,
    symbol: input.symbol,
  });
}

export function minProfitLockImprovedStop(input: {
  side: 'BUY' | 'SELL';
  markPrice: number;
  entryPrice: number;
  peakMfe: number;
  currentMfe: number;
  currentStop: number;
  candidateStop: number;
  minLockPoints: number;
  minPeakBeforeLock: number;
  symbol: string;
}): number | null {
  const locked = stopWithRetraceMinProfitLock({
    side: input.side,
    entryPrice: input.entryPrice,
    peakMfe: input.peakMfe,
    currentMfe: input.currentMfe,
    stopLoss: input.candidateStop,
    minLockPoints: input.minLockPoints,
    minPeakBeforeLock: input.minPeakBeforeLock,
    symbol: input.symbol,
  });
  if (!stopsValidForBroker(input.side, input.markPrice, locked, undefined, input.symbol)) return null;
  if (input.side === 'BUY') {
    if (locked <= input.currentStop + 1e-9) return null;
  } else if (locked >= input.currentStop - 1e-9) {
    return null;
  }
  return locked;
}