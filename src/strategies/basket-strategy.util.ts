import { StrategyId } from './strategy.types';

export function isBasketMultiEntryStrategy(strategyId?: StrategyId | string): boolean {
  return strategyId === 'ZONE_BASKET' || strategyId === 'CANDLE_PATTERN_CONFIRM';
}
