import { StrategyId } from '../strategy.types';

export const SMC_GOLD_STRATEGY_IDS = ['SMC_GOLD_PRO', 'SMC_GOLD_CHALLENGE'] as const;
export type SmcGoldStrategyId = (typeof SMC_GOLD_STRATEGY_IDS)[number];

export function isSmcGoldStrategy(strategyId: string | StrategyId): strategyId is SmcGoldStrategyId {
  return (SMC_GOLD_STRATEGY_IDS as readonly string[]).includes(strategyId);
}
