import { StrategyId } from './strategy.types';

/** Strategies that must not place MT5 orders via auto-trade (empty = all catalog strategies may trade). */
export const ANALYSIS_ONLY_STRATEGY_IDS = new Set<StrategyId>();

export function isAnalysisOnlyStrategy(id?: string | StrategyId): boolean {
  return Boolean(id && ANALYSIS_ONLY_STRATEGY_IDS.has(id as StrategyId));
}