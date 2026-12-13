import { PriceBar, StrategyParams, TradeSignal } from './strategy.types';

function emaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0];
  for (let i = 0; i < values.length; i += 1) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function evaluateEmaCrossSignal(bars: PriceBar[], params: StrategyParams): TradeSignal {
  const fastPeriod = Math.max(2, Math.floor(params.fastPeriod ?? 9));
  const slowPeriod = Math.max(fastPeriod + 1, Math.floor(params.slowPeriod ?? 21));
  if (bars.length < slowPeriod + 2) return 'HOLD';

  const closes = bars.map((bar) => bar.close);
  const fast = emaSeries(closes, fastPeriod);
  const slow = emaSeries(closes, slowPeriod);
  const i = closes.length - 1;
  const prev = i - 1;
  if (fast[prev] <= slow[prev] && fast[i] > slow[i]) return 'BUY';
  if (fast[prev] >= slow[prev] && fast[i] < slow[i]) return 'SELL';
  return 'HOLD';
}

export function emaCrossBarSignal(bars: PriceBar[], index: number, params: StrategyParams): TradeSignal {
  return evaluateEmaCrossSignal(bars.slice(0, index + 1), params);
}
