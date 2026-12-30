import { roundTrailPx } from './half-profit-trail.util';
import { isGoldScalpStrategyId } from './gold-scalp-family.util';
import { slTrailOn } from './sl-trail';
import type { PriceBar, StrategyId } from './strategy.types';
import { isXauusdMrpcStrategyId } from './xauusd-mrpc-family.util';

/**
 * How auto trade ends the trades of the backtest (backtest-report.ts): at the chosen target or at an SL that keeps
 * half of the best move. TRAIL is the "All TP" run of the backtest: no fixed target.
 */
export const SHARED_EXIT_MODES = ['TP1', 'TP2', 'TP3', 'TRAIL'] as const;
export type SharedExitMode = (typeof SHARED_EXIT_MODES)[number];
export const SHARED_EXIT_DEFAULT: SharedExitMode = 'TP1';
/** Part of the best move that the trailing SL of the backtest keeps. */
export const BACKTEST_TRAIL_LOCK_PCT = 50;

/** Closer levels are refused by the broker (stopsValidForBroker). */
export const SHARED_MIN_LEVEL_POINTS = 0.2;

type Side = 'BUY' | 'SELL';

/** Strategies whose live entries come from the backtest's own setups (shared-live.ts). */
const SHARED_ENTRY_IDS: ReadonlySet<string> = new Set<StrategyId>([
  'AI_MOMENTUM', 'EMA_CROSS', 'RSI_REVERSION', 'EMA_200_CROSS', 'LIQUIDITY_SWEEP', 'MSM_SCALP', 'SRR_SCALP',
  'SIDEWAYS_BREAKOUT', 'SIDEWAYS_BREAKOUT_V2', 'SIDEWAYS_BREAKOUT_V3', 'SILVER_BULLET', 'VOLATILITY_BREAKOUT',
  'RANGE_TRADING', 'BREAKOUT_RETEST_FIB', 'XAUUSD_SESSION_BREAKOUT', 'SMART_SR_BREAKOUT', 'MTF_TREND_FOLLOWING',
  'XAUUSD_MRPC_SCALP', 'XAUUSD_MRPC_SWING', 'XAUUSD_MRPC_SWING_H4', 'SMC_GOLD_PRO', 'SMC_GOLD_CHALLENGE',
]);

export function usesSharedEntry(strategyId?: string): boolean {
  return strategyId !== undefined && SHARED_ENTRY_IDS.has(strategyId);
}

/**
 * Strategies that auto trade runs by the rules of the backtest: Gold Scalp (its own entry finder) and those above.
 * PDH/PDL, Ichimoku Cloud, Gold 40/75 EMA and FVG + IFVG have their own engines, which the user approved.
 */
export function usesSharedExit(strategyId?: string): boolean {
  return isGoldScalpStrategyId(strategyId) || usesSharedEntry(strategyId);
}

export function sharedExitMode(value: unknown): SharedExitMode {
  if (value === 'TP4') return 'TP3';
  return SHARED_EXIT_MODES.includes(value as SharedExitMode) ? (value as SharedExitMode) : SHARED_EXIT_DEFAULT;
}

/** PEAK: half of the best move. ATR: Volatility Breakout's own trailing SL. STEP: sl-trail.ts. NONE: the SL stays where it is. */
export type SharedTrailRule = 'PEAK' | 'ATR' | 'STEP' | 'NONE';

/** The exit the backtest uses for this strategy and choice; `target` is the level that closes the trade. */
export function backtestExitRule(
  strategyId: string | undefined, mode: SharedExitMode, params: { trailPeakLockPct?: number; slTrail?: number } = {},
): { target?: 'TP1' | 'TP2' | 'TP3'; trail: SharedTrailRule; lockPct: number } {
  const target = mode === 'TRAIL' ? undefined : mode;
  // SL trail takes the place of the strategy's own trailing SL; All TP then ends at TP3.
  if (slTrailOn(params)) return { target: target ?? 'TP3', trail: 'STEP', lockPct: BACKTEST_TRAIL_LOCK_PCT };
  // The All TP run of Session Breakout ends at TP3 or the SL.
  if (strategyId === 'XAUUSD_SESSION_BREAKOUT') return { target: target ?? 'TP3', trail: 'NONE', lockPct: BACKTEST_TRAIL_LOCK_PCT };
  if (strategyId === 'VOLATILITY_BREAKOUT' && (mode === 'TP1' || mode === 'TRAIL')) return { trail: 'ATR', lockPct: BACKTEST_TRAIL_LOCK_PCT };
  const fixedLock = mode === 'TRAIL' && isXauusdMrpcStrategyId(strategyId);
  return { target, trail: 'PEAK', lockPct: fixedLock ? BACKTEST_TRAIL_LOCK_PCT : params.trailPeakLockPct ?? BACKTEST_TRAIL_LOCK_PCT };
}

/** False when the SL or the chosen target is too close to the entry for an order. */
export function sharedLevelsTradable(entry: number, stopLoss: number, target?: number): boolean {
  const far = (level: number) => Math.abs(level - entry) + 1e-9 >= SHARED_MIN_LEVEL_POINTS;
  return far(stopLoss) && (target === undefined || far(target));
}

/** Best price at which the trade could have been closed: candles are bid prices, a SELL closes at the ask. */
export function bestClosePrice(side: Side, best: number, bar: Pick<PriceBar, 'high' | 'low'>, spread: number): number {
  return side === 'BUY' ? Math.max(best, bar.high) : Math.min(best, bar.low + spread);
}

/** The SL that keeps `lockPct` of the best move from the fill, and never wider than before. */
export function trailedStop(input: {
  side: Side; fill: number; stopLoss: number; best: number; lockPct: number; symbol?: string;
}): number {
  const dir = input.side === 'BUY' ? 1 : -1;
  const gained = (input.best - input.fill) * dir;
  if (!(gained > 0)) return input.stopLoss;
  const next = roundTrailPx(input.symbol, input.fill + dir * gained * (input.lockPct / 100));
  return (next - input.stopLoss) * dir > 1e-9 ? next : input.stopLoss;
}

/** A broker refuses an SL this close to the price, or beyond it. */
export function stopTooClose(side: Side, price: number, stopLoss: number): boolean {
  return (price - stopLoss) * (side === 'BUY' ? 1 : -1) < SHARED_MIN_LEVEL_POINTS - 1e-9;
}
