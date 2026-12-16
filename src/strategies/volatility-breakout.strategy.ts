import { priceDigits } from './chart-trade-levels.util';
import { applyGlobalMaxStopLoss } from './stop-loss-cap.util';
import { BacktestTrade, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export interface VolatilityParams {
  donchianPeriod: number;
  atrPeriod: number;
  atrAvgBars: number;
  slAtrMultiplier: number;
  trailAtrMultiplier: number;
  rewardMultiple: number;
}

export interface VolatilitySetup {
  side: 'BUY' | 'SELL';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  trailExitPrice: number;
  trailExitTime: number;
  reason: string;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

export function resolveVolatilityParams(params: StrategyParams | Record<string, number>): VolatilityParams {
  const read = (key: keyof VolatilityParams, fallback: number) => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    donchianPeriod: Math.max(5, Math.floor(read('donchianPeriod', 20))),
    atrPeriod: Math.max(2, Math.floor(read('atrPeriod', 14))),
    atrAvgBars: Math.max(2, Math.floor(read('atrAvgBars', 5))),
    slAtrMultiplier: Math.max(0.2, read('slAtrMultiplier', 1.5)),
    trailAtrMultiplier: Math.max(0.2, read('trailAtrMultiplier', 2)),
    rewardMultiple: Math.max(1, read('rewardMultiple', 2)),
  };
}

export function volatilityAtrSeries(bars: PriceBar[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length < period) return out;
  const tr = bars.map((bar, index) => {
    if (index === 0) return bar.high - bar.low;
    const prev = bars[index - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev));
  });
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += tr[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < tr.length; i += 1) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

function average(values: Array<number | null>, from: number, to: number): number | null {
  let sum = 0;
  let count = 0;
  for (let i = from; i <= to; i += 1) {
    const value = values[i];
    if (value == null) return null;
    sum += value;
    count += 1;
  }
  return count ? sum / count : null;
}

export function scanVolatilityBreakoutSetups(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  symbol = 'XAUUSD',
  /** Backtest only: the initial stop is never farther than this from the entry. */
  maxStopLossPoints?: number,
): VolatilitySetup[] {
  const params = resolveVolatilityParams(paramsInput);
  const atr = volatilityAtrSeries(bars, params.atrPeriod);
  const setups: VolatilitySetup[] = [];
  let busyUntil = -1;
  const start = Math.max(params.donchianPeriod, params.atrPeriod + params.atrAvgBars);

  for (let i = start; i < bars.length; i += 1) {
    const bar = bars[i];
    if (bar.time <= busyUntil) continue;
    const atrNow = atr[i];
    const atrAvg = average(atr, i - params.atrAvgBars, i - 1);
    if (atrNow == null || atrAvg == null || !(atrNow > atrAvg)) continue;

    let upper = -Infinity;
    let lower = Infinity;
    for (let j = i - params.donchianPeriod; j < i; j += 1) {
      upper = Math.max(upper, bars[j].high);
      lower = Math.min(lower, bars[j].low);
    }
    const side = bar.close > upper ? 'BUY' : bar.close < lower ? 'SELL' : null;
    if (!side) continue;

    const entry = roundPx(symbol, bar.close);
    const risk = atrNow * params.slAtrMultiplier;
    const ownStop = roundPx(symbol, side === 'BUY' ? entry - risk : entry + risk);
    const stop = maxStopLossPoints ? applyGlobalMaxStopLoss(symbol, side, entry, ownStop, maxStopLossPoints) : ownStop;
    const target = roundPx(symbol, side === 'BUY' ? entry + risk * params.rewardMultiple : entry - risk * params.rewardMultiple);
    const trail = walkTrail(bars, i, side, entry, stop, atr, params.trailAtrMultiplier);
    const setup: VolatilitySetup = {
      side,
      signalTime: bar.time,
      entryTime: bar.time,
      entryPrice: entry,
      stopLoss: stop,
      takeProfit1: target,
      takeProfit2: roundPx(symbol, side === 'BUY' ? entry + risk * (params.rewardMultiple + 1) : entry - risk * (params.rewardMultiple + 1)),
      takeProfit3: roundPx(symbol, side === 'BUY' ? entry + risk * (params.rewardMultiple + 2) : entry - risk * (params.rewardMultiple + 2)),
      trailExitPrice: roundPx(symbol, trail.exitPrice),
      trailExitTime: trail.exitTime,
      reason: side === 'BUY'
        ? `Donchian breakout up. ATR ${atrNow.toFixed(2)} is above the prior ${params.atrAvgBars}-bar average. Stop ${params.slAtrMultiplier} ATR, trail ${params.trailAtrMultiplier} ATR.`
        : `Donchian breakout down. ATR ${atrNow.toFixed(2)} is above the prior ${params.atrAvgBars}-bar average. Stop ${params.slAtrMultiplier} ATR, trail ${params.trailAtrMultiplier} ATR.`,
    };
    setups.push(setup);
    busyUntil = trail.exitTime;
  }
  return setups;
}

function walkTrail(
  bars: PriceBar[],
  entryIndex: number,
  side: 'BUY' | 'SELL',
  entry: number,
  initialStop: number,
  atr: Array<number | null>,
  trailMultiplier: number,
): { exitTime: number; exitPrice: number } {
  let stop = initialStop;
  for (let i = entryIndex + 1; i < bars.length; i += 1) {
    const bar = bars[i];
    const hit = side === 'BUY' ? bar.low <= stop : bar.high >= stop;
    if (hit) return { exitTime: bar.time, exitPrice: stop };
    const atrNow = atr[i] ?? atr[i - 1];
    if (atrNow == null || atrNow <= 0) continue;
    const trailed = side === 'BUY' ? bar.close - atrNow * trailMultiplier : bar.close + atrNow * trailMultiplier;
    stop = side === 'BUY' ? Math.max(stop, trailed) : Math.min(stop, trailed);
  }
  const last = bars.at(-1);
  return { exitTime: last?.time ?? bars[entryIndex].time, exitPrice: last?.close ?? entry };
}

export function simulateVolatilityTrades(setups: VolatilitySetup[]): BacktestTrade[] {
  return setups.map((setup) => {
    const points = setup.side === 'BUY'
      ? setup.trailExitPrice - setup.entryPrice
      : setup.entryPrice - setup.trailExitPrice;
    return {
      side: setup.side,
      entryTime: setup.entryTime,
      entryPrice: setup.entryPrice,
      exitTime: setup.trailExitTime,
      exitPrice: setup.trailExitPrice,
      points,
    };
  });
}

export function donchianLines(bars: PriceBar[], period: number): { upper: Array<number | null>; lower: Array<number | null> } {
  const upper: Array<number | null> = new Array(bars.length).fill(null);
  const lower: Array<number | null> = new Array(bars.length).fill(null);
  for (let i = period; i < bars.length; i += 1) {
    let high = -Infinity;
    let low = Infinity;
    for (let j = i - period; j < i; j += 1) {
      high = Math.max(high, bars[j].high);
      low = Math.min(low, bars[j].low);
    }
    upper[i] = high;
    lower[i] = low;
  }
  return { upper, lower };
}

export function evaluateVolatilityLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
}): { signal: TradeSignal; note?: string; entryPrice?: number; stopLoss?: number; takeProfit?: number } {
  const params = resolveVolatilityParams(input.params);
  if (input.bars.length < params.donchianPeriod + params.atrPeriod + 5) {
    return { signal: 'HOLD', note: 'Volatility breakout is waiting for 20 Donchian candles and ATR.' };
  }
  const setups = scanVolatilityBreakoutSetups(input.bars, input.params, input.symbol);
  const lastBarTime = input.bars.at(-1)?.time ?? 0;
  const last = [...setups].reverse().find((setup) => setup.signalTime === lastBarTime);
  if (!last) {
    return { signal: 'HOLD', note: 'No Donchian close outside the 20-bar channel with rising ATR.' };
  }
  return {
    signal: last.side,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
  };
}
