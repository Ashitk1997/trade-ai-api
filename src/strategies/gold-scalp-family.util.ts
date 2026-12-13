import { StrategyId } from './strategy.types';

export function isGoldScalpStrategyId(id?: string | StrategyId): boolean {
  return (
    id === 'GOLD_SCALP'
    || id === 'GOLD_SCALP_2H4'
    || id === 'GOLD_SCALP_SWEEP'
    || id === 'GOLD_SCALP_H1'
    || id === 'GOLD_SCALP_M5'
  );
}