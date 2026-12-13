import { StrategyParams, TradeSignal } from './strategy.types';

export function evaluateMomentumSignal(input: {
  referenceAsk: number;
  ask: number;
  movePercent: number;
}): TradeSignal {
  const { referenceAsk, ask, movePercent } = input;
  if (!Number.isFinite(referenceAsk) || referenceAsk <= 0 || !Number.isFinite(ask) || movePercent <= 0) {
    return 'HOLD';
  }
  const upper = referenceAsk * (1 + movePercent / 100);
  const lower = referenceAsk * (1 - movePercent / 100);
  if (ask >= upper) return 'BUY';
  if (ask <= lower) return 'SELL';
  return 'HOLD';
}

export function momentumParams(params: StrategyParams) {
  return { movePercent: params.movePercent ?? 0.05 };
}
