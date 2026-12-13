import { calculatePipDistance } from '../candlestick-strategies/core/pip-calculation.util';
import { StrategyId } from '../strategies/strategy.types';
import { roundPrice } from './auto-trade-risk.util';

/** Plan card: 100-pip SL on XAUUSD (1 pip = 0.1 price). */
export const CHALLENGE_SL_PIPS = 100;
export const CHALLENGE_SL_PRICE_POINTS = calculatePipDistance('XAUUSD', CHALLENGE_SL_PIPS);

export type ChallengeCapitalTier = '100_1000' | '500_5000' | '1000_10000';

export const CHALLENGE_TIER_IDS: readonly ChallengeCapitalTier[] = ['100_1000', '500_5000', '1000_10000'];

/** Default tier ($100 plan) — kept for older imports. */
export const CHALLENGE_START_BALANCE_USD = 100;
export const CHALLENGE_TARGET_BALANCE_USD = 1000;
export const CHALLENGE_MAX_DAYS = 20;
/** Not enforced — card “2 trades/day” removed per user; daily profit cap + lots still apply. */
export const CHALLENGE_MAX_OPENS_PER_DAY = 999;

export type ChallengeDayRow = {
  day: number;
  dailyProfitTargetUsd: number;
  targetBalanceUsd: number;
  lotSize: number;
};

/** $100 → $1000 challenge table (days 1–12 from plan card; 13–20 extended for 20-day title). */
export const GOLD_1000_CHALLENGE_PLAN: readonly ChallengeDayRow[] = [
  { day: 1, dailyProfitTargetUsd: 20, targetBalanceUsd: 120, lotSize: 0.01 },
  { day: 2, dailyProfitTargetUsd: 30, targetBalanceUsd: 150, lotSize: 0.01 },
  { day: 3, dailyProfitTargetUsd: 40, targetBalanceUsd: 190, lotSize: 0.01 },
  { day: 4, dailyProfitTargetUsd: 50, targetBalanceUsd: 240, lotSize: 0.01 },
  { day: 5, dailyProfitTargetUsd: 60, targetBalanceUsd: 300, lotSize: 0.02 },
  { day: 6, dailyProfitTargetUsd: 70, targetBalanceUsd: 370, lotSize: 0.02 },
  { day: 7, dailyProfitTargetUsd: 80, targetBalanceUsd: 450, lotSize: 0.02 },
  { day: 8, dailyProfitTargetUsd: 90, targetBalanceUsd: 540, lotSize: 0.03 },
  { day: 9, dailyProfitTargetUsd: 100, targetBalanceUsd: 640, lotSize: 0.03 },
  { day: 10, dailyProfitTargetUsd: 110, targetBalanceUsd: 750, lotSize: 0.04 },
  { day: 11, dailyProfitTargetUsd: 120, targetBalanceUsd: 870, lotSize: 0.04 },
  { day: 12, dailyProfitTargetUsd: 130, targetBalanceUsd: 1000, lotSize: 0.05 },
  { day: 13, dailyProfitTargetUsd: 140, targetBalanceUsd: 1140, lotSize: 0.05 },
  { day: 14, dailyProfitTargetUsd: 150, targetBalanceUsd: 1290, lotSize: 0.06 },
  { day: 15, dailyProfitTargetUsd: 160, targetBalanceUsd: 1450, lotSize: 0.06 },
  { day: 16, dailyProfitTargetUsd: 170, targetBalanceUsd: 1620, lotSize: 0.07 },
  { day: 17, dailyProfitTargetUsd: 180, targetBalanceUsd: 1800, lotSize: 0.07 },
  { day: 18, dailyProfitTargetUsd: 190, targetBalanceUsd: 1990, lotSize: 0.08 },
  { day: 19, dailyProfitTargetUsd: 200, targetBalanceUsd: 2190, lotSize: 0.08 },
  { day: 20, dailyProfitTargetUsd: 210, targetBalanceUsd: 2400, lotSize: 0.1 },
];

function roundLot(value: number): number {
  return Math.round(value * 100) / 100;
}

function scaleChallengePlan(
  base: readonly ChallengeDayRow[],
  startBalanceUsd: number,
  scale: number,
): ChallengeDayRow[] {
  const baseStart = CHALLENGE_START_BALANCE_USD;
  return base.map((row) => ({
    day: row.day,
    dailyProfitTargetUsd: row.dailyProfitTargetUsd * scale,
    targetBalanceUsd: startBalanceUsd + (row.targetBalanceUsd - baseStart) * scale,
    lotSize: roundLot(row.lotSize * scale),
  }));
}

const TIER_META: Record<
  ChallengeCapitalTier,
  { startBalanceUsd: number; targetBalanceUsd: number; label: string; plan: readonly ChallengeDayRow[] }
> = {
  '100_1000': {
    startBalanceUsd: 100,
    targetBalanceUsd: 1000,
    label: '$100→$1000',
    plan: GOLD_1000_CHALLENGE_PLAN,
  },
  '500_5000': {
    startBalanceUsd: 500,
    targetBalanceUsd: 5000,
    label: '$500→$5000',
    plan: scaleChallengePlan(GOLD_1000_CHALLENGE_PLAN, 500, 5),
  },
  '1000_10000': {
    startBalanceUsd: 1000,
    targetBalanceUsd: 10_000,
    label: '$1000→$10000',
    plan: scaleChallengePlan(GOLD_1000_CHALLENGE_PLAN, 1000, 10),
  },
};

export const GOLD_5000_CHALLENGE_PLAN = TIER_META['500_5000'].plan;
export const GOLD_10000_CHALLENGE_PLAN = TIER_META['1000_10000'].plan;

export function resolveChallengeTier(raw?: string | null): ChallengeCapitalTier {
  if (raw === '500_5000') return '500_5000';
  if (raw === '1000_10000') return '1000_10000';
  return '100_1000';
}

export function challengeTierLabel(tier: ChallengeCapitalTier): string {
  return TIER_META[tier].label;
}

export function challengeStartBalance(tier: ChallengeCapitalTier = '100_1000'): number {
  return TIER_META[tier].startBalanceUsd;
}

export function challengeTargetBalance(tier: ChallengeCapitalTier = '100_1000'): number {
  return TIER_META[tier].targetBalanceUsd;
}

export function challengePlanTable(tier: ChallengeCapitalTier = '100_1000'): readonly ChallengeDayRow[] {
  return TIER_META[tier].plan;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function usesGold1000Challenge(strategyId: StrategyId | string | undefined): boolean {
  return strategyId === 'SMC_GOLD_CHALLENGE';
}

export function istCalendarDayKey(now = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function challengeDayIndexFromStart(startDateIst: string, now = new Date()): number {
  const startMs = new Date(`${startDateIst}T00:00:00+05:30`).getTime();
  if (!Number.isFinite(startMs)) return 1;
  const todayIst = istCalendarDayKey(now);
  const todayMs = new Date(`${todayIst}T00:00:00+05:30`).getTime();
  const diffDays = Math.floor((todayMs - startMs) / 86_400_000);
  return Math.min(CHALLENGE_MAX_DAYS, Math.max(1, diffDays + 1));
}

export function challengeRowForIndex(dayIndex: number, tier: ChallengeCapitalTier = '100_1000'): ChallengeDayRow {
  const plan = challengePlanTable(tier);
  const row = plan.find((item) => item.day === dayIndex);
  return row ?? plan[plan.length - 1]!;
}

export type ChallengeRuntimeSnapshot = {
  tier: ChallengeCapitalTier;
  dayIndex: number;
  row: ChallengeDayRow;
  opensToday: number;
  realizedUsdToday: number;
  realizedUsdSinceStart: number;
  planBalanceUsd: number;
  complete: boolean;
  blockReason?: string;
};

export function evaluateChallengeRuntime(input: {
  tier?: ChallengeCapitalTier | string | null;
  startDateIst: string;
  opensToday: number;
  realizedUsdToday: number;
  realizedUsdSinceStart: number;
  now?: Date;
}): ChallengeRuntimeSnapshot {
  const tier = resolveChallengeTier(input.tier);
  const startBalance = challengeStartBalance(tier);
  const targetBalance = challengeTargetBalance(tier);
  const dayIndex = challengeDayIndexFromStart(input.startDateIst, input.now);
  const row = challengeRowForIndex(dayIndex, tier);
  const planBalanceUsd = startBalance + input.realizedUsdSinceStart;
  let complete = planBalanceUsd >= targetBalance || dayIndex > CHALLENGE_MAX_DAYS;
  let blockReason: string | undefined;

  if (complete) {
    blockReason =
      planBalanceUsd >= targetBalance
        ? `${challengeTierLabel(tier)} target reached (plan balance $${planBalanceUsd.toFixed(2)}).`
        : `Challenge ended after day ${CHALLENGE_MAX_DAYS}.`;
  } else if (input.realizedUsdToday >= row.dailyProfitTargetUsd) {
    blockReason = `Day ${dayIndex} profit target $${row.dailyProfitTargetUsd} reached ($${input.realizedUsdToday.toFixed(2)} closed today).`;
    complete = false;
  }

  return {
    tier,
    dayIndex,
    row,
    opensToday: input.opensToday,
    realizedUsdToday: input.realizedUsdToday,
    realizedUsdSinceStart: input.realizedUsdSinceStart,
    planBalanceUsd,
    complete,
    blockReason,
  };
}

export function challengeBlocksNewEntry(snapshot: ChallengeRuntimeSnapshot): boolean {
  return snapshot.complete || Boolean(snapshot.blockReason);
}

/** Params overlay: compulsory 100-pip (10.00 price on XAUUSD) SL + plan lot encoded for logging. */
export function challengeStopLossFromEntry(symbol: string, side: 'BUY' | 'SELL', entry: number): number {
  return side === 'BUY'
    ? roundPrice(symbol, entry - CHALLENGE_SL_PRICE_POINTS)
    : roundPrice(symbol, entry + CHALLENGE_SL_PRICE_POINTS);
}

export function applyChallengeParamsOverlay(
  params: Record<string, number>,
  row: ChallengeDayRow,
): Record<string, number> {
  return {
    ...params,
    stopLossPoints: CHALLENGE_SL_PRICE_POINTS,
    challengeDay: row.day,
    challengeLot: row.lotSize,
    challengeDailyTargetUsd: row.dailyProfitTargetUsd,
  };
}