import { STRATEGY_IDS, StrategyId } from '../strategies/strategy.types';

/** Strategies that may send Telegram signal alerts (add-on or primary lane). */
export function telegramAlertsSupported(strategyId: StrategyId): boolean {
  // Ichimoku Cloud has no fixed targets, which these alerts need.
  if (strategyId === 'AI_MOMENTUM' || strategyId === 'ICHIMOKU_CLOUD') return false;
  return (STRATEGY_IDS as readonly string[]).includes(strategyId);
}
