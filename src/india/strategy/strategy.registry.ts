import { CANDLESTICK_STRATEGIES } from './candlestick';
import { EMA_PULLBACK } from './ema-pullback';
import { FVG_IFVG } from './fvg-ifvg';
import { FUSION_AI } from './fusion-ai';
import { ICHIMOKU_CLOUD } from './ichimoku-cloud';
import { OPENING_RANGE_MIDPOINT, OPENING_RANGE_PREVIOUS_DAY } from './opening-range-midpoint';
import { OPENING_RANGE_RETEST } from './opening-range-retest';
import { FVG_ENTRY_OPTIONS, optionsOf, Strategy, StrategyOptions } from './strategy.types';

/** Add new strategies to this list. */
export const STRATEGIES: Strategy[] = [...CANDLESTICK_STRATEGIES, OPENING_RANGE_RETEST, OPENING_RANGE_MIDPOINT, OPENING_RANGE_PREVIOUS_DAY, ICHIMOKU_CLOUD, EMA_PULLBACK, FVG_IFVG];

/**
 * Strategies that only auto trade (not in India alerts or the strategy backtest): India Fusion AI has its own alerts
 * and its own backtest with the same rules.
 */
export const tradingStrategies = (): Strategy[] => [...STRATEGIES, FUSION_AI];

export const findStrategy = (id: string) => tradingStrategies().find((strategy) => strategy.id === id);

/** Short names after # in Telegram alerts, e.g. "#BE NIFTY 25100 PE BUY 120". */
const CODES: Record<string, string> = {
  BULLISH_ENGULFING: 'BUE', BEARISH_ENGULFING: 'BE', MORNING_STAR: 'MS', EVENING_STAR: 'ES', HAMMER: 'HM',
  SHOOTING_STAR: 'SS', OPENING_RANGE_RETEST: 'ORR', OPENING_RANGE_MIDPOINT: 'RR50', OPENING_RANGE_PREVIOUS_DAY: 'RPD',
  FUSION_AI: 'IFA', ICHIMOKU_CLOUD: 'ICH', EMA_PULLBACK: 'EMA', FVG_IFVG: 'FVG',
};

/** The strategy's short name; a new strategy without one gets the first letters of its id. */
export function strategyCode(id: string): string {
  return CODES[id] ?? id.split('_').map((word) => word[0]).join('').slice(0, 4);
}

/** Why a strategy cannot run with these settings, or null. A backtest may use any timeframe (`anyTimeframe`). */
export function settingsProblem(
  strategyId: string, timeframe: number, lots: number,
  trail: { trailDistanceR?: number; trailRemoveTarget?: boolean; entryUntil?: string } & StrategyOptions = {},
  anyTimeframe = false,
): string | null {
  if (trail.trailRemoveTarget && trail.trailDistanceR === undefined) return 'A target can only be removed with a trailing stop.';
  const strategy = findStrategy(strategyId);
  if (!anyTimeframe && strategy?.timeframes && !strategy.timeframes.some((allowed) => allowed === timeframe)) {
    return `${strategy.name} works only on ${strategy.timeframes.join(', ')} min.`;
  }
  if (trail.entryUntil !== undefined && !strategy?.entryUntil?.includes(trail.entryUntil)) {
    return strategy?.entryUntil ? `Entries can stop at ${strategy.entryUntil.join(' or ')}.` : `${strategy?.name ?? 'This strategy'} has no entry end time.`;
  }
  const options = Object.keys(optionsOf(trail));
  const isEntry = (key: string) => FVG_ENTRY_OPTIONS.some((entry) => entry === key);
  if (!strategy?.fvgEntries && options.some(isEntry)) return `${strategy?.name ?? 'This strategy'} has no FVG entries to switch.`;
  if (strategy?.fvgEntries && FVG_ENTRY_OPTIONS.every((entry) => trail[entry] === false)) return 'Keep at least one entry on.';
  if (strategy?.fixedTarget && (trail.targetR || trail.stopPoints)) return `${strategy.name} has its own SL and target.`;
  if (trail.stopPoints && trail.stopPoints < 1) return 'The SL must be at least 1 index point.';
  if (!strategy?.configurable && options.some((key) => !['targetR', 'stopPoints', 'slTrail'].includes(key) && !isEntry(key))) {
    return `${strategy?.name ?? 'This strategy'} has no side, max SL or trades-per-day settings.`;
  }
  if (strategy?.evenLots && lots % 2 !== 0) {
    return `${strategy.name} sells half at the first target, so use 2, 4, 6… lots.`;
  }
  if (strategy?.partExits && trail.trailDistanceR !== undefined) {
    return `${strategy.name} has its own exits: turn the trailing stop off.`;
  }
  return null;
}
