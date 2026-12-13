import { StrategyId } from '../strategies/strategy.types';

export function strategyDisplayId(id: StrategyId): string {
  return id.replaceAll('_', ' ');
}
