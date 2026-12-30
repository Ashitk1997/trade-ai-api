import { strategyCodeOf } from '../forex-alerts/forex-alert-strategies';
import { strategyCode, tradingStrategies } from '../india/strategy/strategy.registry';
import { mergedStrategyCatalog } from '../strategies/strategy-catalog';
import { strategyKey, type StrategyMarket } from './strategy-access.util';

export type ListedStrategy = { key: string; market: StrategyMarket; id: string; name: string; code: string };

/** Every strategy a customer can meet, forex first. */
export function listedStrategies(): ListedStrategy[] {
  const row = (market: StrategyMarket, id: string, name: string, code: string): ListedStrategy => ({ key: strategyKey(market, id), market, id, name, code });
  return [
    ...mergedStrategyCatalog().map(({ id, name }) => row('FOREX', id, name, strategyCodeOf(id))),
    ...tradingStrategies().map(({ id, name }) => row('INDIA', id, name, strategyCode(id))),
  ];
}
