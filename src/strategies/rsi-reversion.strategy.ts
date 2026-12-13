import { PriceBar, StrategyParams, TradeSignal } from './strategy.types';

function rsiAt(closes: number[], period: number, index: number): number | null {
  if (index < period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = index - period + 1; i <= index; i += 1) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) gains += delta;
    else losses -= delta;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

export function evaluateRsiReversionSignal(bars: PriceBar[], params: StrategyParams): TradeSignal {
  const period = Math.max(2, Math.floor(params.rsiPeriod ?? 14));
  const oversold = params.oversold ?? 30;
  const overbought = params.overbought ?? 70;
  if (bars.length < period + 2) return 'HOLD';

  const closes = bars.map((bar) => bar.close);
  const i = closes.length - 1;
  const rsi = rsiAt(closes, period, i);
  const prevRsi = rsiAt(closes, period, i - 1);
  if (rsi === null || prevRsi === null) return 'HOLD';
  if (prevRsi <= oversold && rsi > oversold) return 'BUY';
  if (prevRsi >= overbought && rsi < overbought) return 'SELL';
  return 'HOLD';
}

export function rsiBarSignal(bars: PriceBar[], index: number, params: StrategyParams): TradeSignal {
  return evaluateRsiReversionSignal(bars.slice(0, index + 1), params);
}
