import { CANDLESTICK_STRATEGIES } from './candlestick';
import { OPENING_RANGE_MIDPOINT, OPENING_RANGE_PREVIOUS_DAY } from './opening-range-midpoint';
import { OPENING_RANGE_RETEST } from './opening-range-retest';
import { Strategy } from './strategy.types';

/** Add new strategies to this list. */
export const STRATEGIES: Strategy[] = [...CANDLESTICK_STRATEGIES, OPENING_RANGE_RETEST, OPENING_RANGE_MIDPOINT, OPENING_RANGE_PREVIOUS_DAY];

export const findStrategy = (id: string) => STRATEGIES.find((strategy) => strategy.id === id);

/** Short names after # in Telegram alerts, e.g. "#BE NIFTY 25100 PE BUY 120". */
const CODES: Record<string, string> = {
  BULLISH_ENGULFING: 'BUE', BEARISH_ENGULFING: 'BE', MORNING_STAR: 'MS', EVENING_STAR: 'ES', HAMMER: 'HM',
  SHOOTING_STAR: 'SS', OPENING_RANGE_RETEST: 'ORR', OPENING_RANGE_MIDPOINT: 'RR50', OPENING_RANGE_PREVIOUS_DAY: 'RPD',
};

/** The strategy's short name; a new strategy without one gets the first letters of its id. */
export function strategyCode(id: string): string {
  return CODES[id] ?? id.split('_').map((word) => word[0]).join('').slice(0, 4);
}

/** Why a strategy cannot run with these settings, or null. */
export function settingsProblem(
  strategyId: string, timeframe: number, lots: number, trail: { trailDistanceR?: number; trailRemoveTarget?: boolean } = {},
): string | null {
  if (trail.trailRemoveTarget && trail.trailDistanceR === undefined) return 'A target can only be removed with a trailing stop.';
  const strategy = findStrategy(strategyId);
  if (strategy?.timeframes && !strategy.timeframes.some((allowed) => allowed === timeframe)) {
    return `${strategy.name} works only on ${strategy.timeframes.join(', ')} min.`;
  }
  if (strategy?.evenLots && lots % 2 !== 0) {
    return `${strategy.name} sells half at the first target, so use 2, 4, 6… lots.`;
  }
  return null;
}
