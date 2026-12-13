import { StrategyParams } from './strategy.types';

export function resolveZoneBasketParams(params: StrategyParams | Record<string, number>) {
  const read = (key: string, fallback: number) => {
    const value = params[key as keyof StrategyParams];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    maxPositionsOverride: Math.max(1, Math.floor(read('maxPositionsOverride', 3))),
    basketProfitTargetUsd: read('basketProfitTargetUsd', 30),
    basketMaxLossUsd: read('basketMaxLossUsd', 30),
  };
}
