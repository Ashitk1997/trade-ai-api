import { StrategyId } from './strategy.types';
import { isGoldScalpStrategyId } from './gold-scalp-family.util';

export const SCALP_TRAIL_STEP_TRIGGER_POINTS = 10;
export const SCALP_TRAIL_STEP_SL_POINTS = 5;
export const SCALP_TRAIL_PEAK_LOCK_PCT = 70;
/** 0 = SL moves by wick % only (no fixed pt floor). */
export const SCALP_TRAIL_MIN_PROFIT_LOCK_POINTS = 0;

const ADDITIONAL_SCALP_IDS = new Set<StrategyId>(['MSM_SCALP', 'SRR_SCALP', 'XAUUSD_MRPC_SCALP']);

export function isScalpingStrategyId(id?: string | StrategyId): boolean {
  if (!id) return false;
  return isGoldScalpStrategyId(id) || ADDITIONAL_SCALP_IDS.has(id as StrategyId);
}

const DEFAULT_ENTRY_COOLDOWN_MS = 3 * 60 * 1000;

/** Cooldown between new **entries** (closes do not extend wait for MRPC growth). */
export function resolveEntryCooldownMs(session: {
  strategyId?: string;
  enableCapitalGrowthMode?: boolean;
}): number {
  if (session.strategyId === 'XAUUSD_MRPC_SCALP') {
    return session.enableCapitalGrowthMode ? 0 : 15_000;
  }
  if (session.strategyId === 'XAUUSD_MRPC_SWING_H4') {
    return 4 * 60 * 60 * 1000;
  }
  if (session.strategyId === 'XAUUSD_MRPC_SWING') {
    return 30 * 60 * 1000;
  }
  if (isGoldScalpStrategyId(session.strategyId) || isScalpingStrategyId(session.strategyId)) {
    return 30_000;
  }
  return DEFAULT_ENTRY_COOLDOWN_MS;
}

function resolveMinProfitLock(session: {
  trailMinProfitLockPoints?: number;
  trailMinProfitLockPeakPoints?: number;
  strategyId?: string;
}): { minProfitLockPoints: number; minProfitLockPeakPoints: number } {
  const isScalp = isScalpingStrategyId(session.strategyId);
  const minLockExplicit = session.trailMinProfitLockPoints;
  const minLock =
    minLockExplicit !== undefined
      ? Math.max(0, minLockExplicit)
      : isScalp
        ? SCALP_TRAIL_MIN_PROFIT_LOCK_POINTS
        : 0;
  const peakExplicit = session.trailMinProfitLockPeakPoints;
  const minPeak =
    minLock > 0
      ? peakExplicit !== undefined && peakExplicit > 0
        ? peakExplicit
        : minLock
      : 0;
  return { minProfitLockPoints: minLock, minProfitLockPeakPoints: minPeak };
}

export function resolveScalpPeakLockPct(value?: number): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return Math.min(99, Math.max(1, Math.round(value)));
  }
  return SCALP_TRAIL_PEAK_LOCK_PCT;
}

export function resolvePointStepTrailForSession(session: {
  strategyId?: string;
  trailStepTriggerPoints?: number;
  trailStepSlPoints?: number;
  trailMinProfitLockPoints?: number;
  trailMinProfitLockPeakPoints?: number;
  enableTargetTrailing?: boolean;
}): {
  usePointStep: boolean;
  triggerPoints: number;
  stepPoints: number;
  minProfitLockPoints: number;
  minProfitLockPeakPoints: number;
} {
  const off = {
    usePointStep: false,
    triggerPoints: 0,
    stepPoints: 0,
    minProfitLockPoints: 0,
    minProfitLockPeakPoints: 0,
  };
  if (!(session.enableTargetTrailing ?? true)) return off;

  const minCfg = resolveMinProfitLock(session);

  /** All strategies: peak/wick % trail only — point-step SL trail is disabled platform-wide. */
  return {
    usePointStep: false,
    triggerPoints: 0,
    stepPoints: 0,
    minProfitLockPoints: minCfg.minProfitLockPoints,
    minProfitLockPeakPoints: minCfg.minProfitLockPeakPoints,
  };
}

export function defaultScalpTrailStepOnSave(
  strategyId: StrategyId,
  input: {
    trailStepTriggerPoints?: number;
    trailStepSlPoints?: number;
    trailMinProfitLockPoints?: number;
    trailMinProfitLockPeakPoints?: number;
  },
  previous?: {
    trailStepTriggerPoints?: number;
    trailStepSlPoints?: number;
    trailMinProfitLockPoints?: number;
    trailMinProfitLockPeakPoints?: number;
  },
): {
  trailStepTriggerPoints: number;
  trailStepSlPoints: number;
  trailMinProfitLockPoints: number;
  trailMinProfitLockPeakPoints: number;
} {
  const minLock =
    input.trailMinProfitLockPoints !== undefined
      ? Math.max(0, input.trailMinProfitLockPoints)
      : (previous?.trailMinProfitLockPoints
        ?? (isScalpingStrategyId(strategyId) ? SCALP_TRAIL_MIN_PROFIT_LOCK_POINTS : 0));
  const minPeak =
    minLock > 0
      ? (input.trailMinProfitLockPeakPoints ?? previous?.trailMinProfitLockPeakPoints ?? minLock)
      : 0;

  return {
    trailStepTriggerPoints: 0,
    trailStepSlPoints: 0,
    trailMinProfitLockPoints: minLock,
    trailMinProfitLockPeakPoints: minPeak,
  };
}