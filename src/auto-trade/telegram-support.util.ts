import { STRATEGY_IDS, StrategyId } from '../strategies/strategy.types';

/** Strategies that may send Telegram signal alerts (add-on or primary lane). */
export function telegramAlertsSupported(strategyId: StrategyId): boolean {
  if (strategyId === 'AI_MOMENTUM') return false;
  return (STRATEGY_IDS as readonly string[]).includes(strategyId);
}
