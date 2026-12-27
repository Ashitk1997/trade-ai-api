import { dateFormat } from './date-format.util';
import { buildTradeLevels, priceDigits } from './chart-trade-levels.util';
import { BacktestTrade, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export interface SidewaysParams {
  rangeLookback: number;
  adxPeriod: number;
  adxRangeMax: number;
  adxBreakoutMin: number;
  atrPeriod: number;
  rangeMinAtr: number;
  rangeMaxAtr: number;
  rsiPeriod: number;
  rsiBuyMax: number;
  rsiSellMin: number;
  fastPeriod: number;
  midPeriod: number;
  emaSlowPeriod: number;
  zoneAtr: number;
  minWickBodyRatio: number;
  retestWindow: number;
  maxTradesPerDay: number;
  slBufferAtr: number;
  minStopPoints: number;
  maxStopPoints: number;
  atrMultiplier: number;
  rewardMultiple: number;
}

export interface SidewaysSetup {
  side: 'BUY' | 'SELL';
  kind: 'RANGE' | 'BREAKOUT';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  rangeHigh: number;
  rangeLow: number;
  reason: string;
  fill: 'close' | 'next-open';
}

export interface SidewaysRange {
  high: number;
  low: number;
  fromTime: number;
  toTime: number;
}

interface IndicatorPack {
  emaFast: number[];
  emaMid: number[];
  emaSlow: number[];
  rsi: Array<number | null>;
  atr: Array<number | null>;
  adx: Array<number | null>;
}

function emaSeries(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0];
  for (let i = 0; i < values.length; i += 1) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function wilder(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

function rsiSeries(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) gain += delta;
    else loss -= delta;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const value = (averageGain: number, averageLoss: number) => (
    averageLoss === 0 ? 100 : 100 - 100 / (1 + averageGain / averageLoss)
  );
  out[period] = value(avgGain, avgLoss);
  for (let i = period + 1; i < closes.length; i += 1) {
    const delta = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (delta > 0 ? delta : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (delta < 0 ? -delta : 0)) / period;
    out[i] = value(avgGain, avgLoss);
  }
  return out;
}

function atrSeries(bars: PriceBar[], period: number): Array<number | null> {
  const tr = bars.map((bar, index) => {
    if (index === 0) return bar.high - bar.low;
    const prevClose = bars[index - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
  });
  return wilder(tr, period);
}

function adxSeries(bars: PriceBar[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length < period * 2 + 1) return out;
  const tr = new Array(bars.length).fill(0);
  const plus = new Array(bars.length).fill(0);
  const minus = new Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i += 1) {
    const up = bars[i].high - bars[i - 1].high;
    const down = bars[i - 1].low - bars[i].low;
    plus[i] = up > down && up > 0 ? up : 0;
    minus[i] = down > up && down > 0 ? down : 0;
    const prevClose = bars[i - 1].close;
    tr[i] = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose),
    );
  }
  let smTr = 0;
  let smPlus = 0;
  let smMinus = 0;
  for (let i = 1; i <= period; i += 1) {
    smTr += tr[i];
    smPlus += plus[i];
    smMinus += minus[i];
  }
  const dx: Array<number | null> = new Array(bars.length).fill(null);
  const writeDx = (index: number) => {
    if (smTr <= 0) {
      dx[index] = 0;
      return;
    }
    const plusDi = (100 * smPlus) / smTr;
    const minusDi = (100 * smMinus) / smTr;
    const sum = plusDi + minusDi;
    dx[index] = sum === 0 ? 0 : (100 * Math.abs(plusDi - minusDi)) / sum;
  };
  writeDx(period);
  for (let i = period + 1; i < bars.length; i += 1) {
    smTr = smTr - smTr / period + tr[i];
    smPlus = smPlus - smPlus / period + plus[i];
    smMinus = smMinus - smMinus / period + minus[i];
    writeDx(i);
  }
  const adxStart = period + period - 1;
  if (adxStart >= bars.length) return out;
  let dxSum = 0;
  for (let i = period; i <= adxStart; i += 1) dxSum += dx[i] ?? 0;
  let adx = dxSum / period;
  out[adxStart] = adx;
  for (let i = adxStart + 1; i < bars.length; i += 1) {
    adx = (adx * (period - 1) + (dx[i] ?? 0)) / period;
    out[i] = adx;
  }
  return out;
}

export function resolveSidewaysParams(params: StrategyParams | Record<string, number>): SidewaysParams {
  const read = (key: keyof SidewaysParams, fallback: number) => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  const fast = Math.max(2, Math.floor(read('fastPeriod', 9)));
  const mid = Math.max(fast + 1, Math.floor(read('midPeriod', 15)));
  return {
    rangeLookback: Math.max(5, Math.floor(read('rangeLookback', 20))),
    adxPeriod: Math.max(2, Math.floor(read('adxPeriod', 14))),
    adxRangeMax: read('adxRangeMax', 20),
    adxBreakoutMin: read('adxBreakoutMin', 20),
    atrPeriod: Math.max(2, Math.floor(read('atrPeriod', 14))),
    rangeMinAtr: Math.max(0.1, read('rangeMinAtr', 0.8)),
    rangeMaxAtr: Math.max(0.2, read('rangeMaxAtr', 4)),
    rsiPeriod: Math.max(2, Math.floor(read('rsiPeriod', 14))),
    rsiBuyMax: read('rsiBuyMax', 45),
    rsiSellMin: read('rsiSellMin', 55),
    fastPeriod: fast,
    midPeriod: mid,
    emaSlowPeriod: Math.max(mid + 1, Math.floor(read('emaSlowPeriod', 200))),
    zoneAtr: Math.max(0.05, read('zoneAtr', 0.25)),
    minWickBodyRatio: Math.max(0.2, read('minWickBodyRatio', 0.8)),
    retestWindow: Math.max(1, Math.floor(read('retestWindow', 6))),
    maxTradesPerDay: Math.max(1, Math.floor(read('maxTradesPerDay', 5))),
    slBufferAtr: Math.max(0, read('slBufferAtr', 0.1)),
    minStopPoints: Math.max(0.01, read('minStopPoints', 1)),
    maxStopPoints: Math.max(Math.max(0.01, read('minStopPoints', 1)), read('maxStopPoints', 20)),
    atrMultiplier: Math.max(0.1, read('atrMultiplier', 2)),
    rewardMultiple: Math.max(0.5, read('rewardMultiple', 2)),
  };
}

export type SidewaysLevelMode = 'fixed' | 'zone' | 'atr';

export function sidewaysLevelMode(strategyId: string): SidewaysLevelMode {
  if (strategyId === 'SIDEWAYS_BREAKOUT_V2') return 'zone';
  if (strategyId === 'SIDEWAYS_BREAKOUT_V3') return 'atr';
  return 'fixed';
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

function clampedRiskLevels(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  rawStop: number,
  minRisk: number,
  maxRisk: number,
  reward: number,
) {
  const entryPx = roundPx(symbol, entry);
  const rawRisk = side === 'BUY' ? entryPx - rawStop : rawStop - entryPx;
  const risk = Math.min(maxRisk, Math.max(minRisk, rawRisk > 0 ? rawRisk : minRisk));
  const stop = side === 'BUY' ? entryPx - risk : entryPx + risk;
  const target = side === 'BUY' ? entryPx + risk * reward : entryPx - risk * reward;
  return {
    entry: entryPx,
    stopLoss: roundPx(symbol, stop),
    takeProfit: roundPx(symbol, target),
  };
}

function istDateKey(unixSec: number): string {
  return dateFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(unixSec * 1000));
}

function buildIndicators(bars: PriceBar[], params: SidewaysParams): IndicatorPack {
  const closes = bars.map((bar) => bar.close);
  return {
    emaFast: emaSeries(closes, params.fastPeriod),
    emaMid: emaSeries(closes, params.midPeriod),
    emaSlow: emaSeries(closes, params.emaSlowPeriod),
    rsi: rsiSeries(closes, params.rsiPeriod),
    atr: atrSeries(bars, params.atrPeriod),
    adx: adxSeries(bars, params.adxPeriod),
  };
}

function rangeAt(
  bars: PriceBar[],
  index: number,
  indicators: IndicatorPack,
  params: SidewaysParams,
): { high: number; low: number; atr: number } | null {
  if (index < params.rangeLookback) return null;
  const atr = indicators.atr[index - 1];
  const adx = indicators.adx[index - 1];
  if (atr == null || adx == null || atr <= 0) return null;
  if (adx >= params.adxRangeMax) return null;
  let high = -Infinity;
  let low = Infinity;
  for (let i = index - params.rangeLookback; i < index; i += 1) {
    high = Math.max(high, bars[i].high);
    low = Math.min(low, bars[i].low);
  }
  const width = high - low;
  if (width < params.rangeMinAtr * atr || width > params.rangeMaxAtr * atr) return null;
  return { high, low, atr };
}

function bullishRejection(bar: PriceBar, rangeLow: number, rangeHigh: number, zone: number, minWick: number): boolean {
  if (bar.close <= bar.open) return false;
  if (bar.close <= rangeLow || bar.close >= rangeHigh) return false;
  if (bar.low > rangeLow + zone) return false;
  const body = bar.close - bar.open;
  const lowerWick = bar.open - bar.low;
  return body > 0 && lowerWick >= minWick * body;
}

function bearishRejection(bar: PriceBar, rangeLow: number, rangeHigh: number, zone: number, minWick: number): boolean {
  if (bar.close >= bar.open) return false;
  if (bar.close >= rangeHigh || bar.close <= rangeLow) return false;
  if (bar.high < rangeHigh - zone) return false;
  const body = bar.open - bar.close;
  const upperWick = bar.high - bar.open;
  return body > 0 && upperWick >= minWick * body;
}

function pushSetup(
  setups: SidewaysSetup[],
  payload: Omit<SidewaysSetup, 'stopLoss' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3' | 'entryPrice' | 'fill'> & { entryPrice: number },
  symbol: string,
  params: StrategyParams,
  zone?: { rawStop: number; minRisk: number; maxRisk: number; fill: 'close' | 'next-open'; reward: number },
) {
  if (zone) {
    const levels = clampedRiskLevels(
      symbol,
      payload.side,
      payload.entryPrice,
      zone.rawStop,
      zone.minRisk,
      zone.maxRisk,
      zone.reward,
    );
    setups.push({
      ...payload,
      fill: zone.fill,
      entryPrice: levels.entry,
      stopLoss: levels.stopLoss,
      takeProfit1: levels.takeProfit,
      takeProfit2: levels.takeProfit,
      takeProfit3: levels.takeProfit,
    });
    return;
  }
  const levels = buildTradeLevels(symbol, payload.side, payload.entryPrice, params);
  setups.push({
    ...payload,
    fill: 'next-open',
    entryPrice: levels.entry,
    stopLoss: levels.stopLoss,
    takeProfit1: levels.takeProfit1,
    takeProfit2: levels.takeProfit2,
    takeProfit3: levels.takeProfit3 ?? levels.takeProfit2,
  });
}

interface PendingBreakout {
  side: 'BUY' | 'SELL';
  level: number;
  rangeHigh: number;
  rangeLow: number;
  expireIndex: number;
  breakoutIndex: number;
}

function retestConfirmed(bar: PriceBar, pending: PendingBreakout, zone: number): boolean {
  if (pending.side === 'BUY') {
    const touched = bar.low <= pending.level + zone;
    const held = bar.close > pending.level;
    return touched && held && bar.close > bar.open;
  }
  const touched = bar.high >= pending.level - zone;
  const held = bar.close < pending.level;
  return touched && held && bar.close < bar.open;
}

function breakoutFailed(bar: PriceBar, pending: PendingBreakout): boolean {
  return pending.side === 'BUY' ? bar.close < pending.level : bar.close > pending.level;
}

export function scanSidewaysBreakoutSetups(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  symbol = 'XAUUSD',
  mode: SidewaysLevelMode = 'fixed',
): SidewaysSetup[] {
  const params = resolveSidewaysParams(paramsInput);
  const indicators = buildIndicators(bars, params);
  const warmup = Math.max(params.rangeLookback, params.emaSlowPeriod, params.adxPeriod * 2) + 2;
  if (bars.length < warmup + 2) return [];

  const setups: SidewaysSetup[] = [];
  const dayCounts = new Map<string, number>();
  let busyUntil = -1;
  let pending: PendingBreakout | null = null;
  let active: { high: number; low: number; since: number } | null = null;

  const canTrade = (time: number) => (dayCounts.get(istDateKey(time)) ?? 0) < params.maxTradesPerDay;
  const markTrade = (time: number) => {
    const key = istDateKey(time);
    dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
  };

  const zoneMode = mode === 'zone';
  const dynamicStop = (side: 'BUY' | 'SELL', entry: number, atrNow: number, zoneRawStop: number) => {
    if (mode === 'fixed') return undefined;
    const distance = Math.max(atrNow, 0) * params.atrMultiplier;
    const rawStop = mode === 'atr'
      ? (side === 'BUY' ? entry - distance : entry + distance)
      : zoneRawStop;
    return {
      rawStop,
      minRisk: params.minStopPoints,
      maxRisk: params.maxStopPoints,
      fill: mode === 'atr' ? 'next-open' as const : 'close' as const,
      reward: params.rewardMultiple,
    };
  };
  for (let i = warmup; i < bars.length - (zoneMode ? 0 : 1); i += 1) {
    const bar = bars[i];
    if (bar.time <= busyUntil) continue;
    const entryBar = zoneMode ? bar : bars[i + 1];
    const entryPrice = zoneMode ? bar.close : entryBar.open;
    const atrNow = indicators.atr[i] ?? indicators.atr[i - 1] ?? 0;
    const zone = Math.max(atrNow * params.zoneAtr, 0.01);

    if (pending && i > pending.breakoutIndex) {
      if (i > pending.expireIndex) pending = null;
      else if (retestConfirmed(bar, pending, zone) && canTrade(entryBar.time)) {
        const side = pending.side;
        const breakoutStop = side === 'BUY'
          ? Math.min(bar.low, pending.level) - atrNow * params.slBufferAtr
          : Math.max(bar.high, pending.level) + atrNow * params.slBufferAtr;
        pushSetup(setups, {
          side,
          kind: 'BREAKOUT',
          signalTime: bar.time,
          entryTime: entryBar.time,
          entryPrice,
          rangeHigh: pending.rangeHigh,
          rangeLow: pending.rangeLow,
          reason: side === 'BUY'
            ? `Breakout retest held above ${pending.level.toFixed(2)} with EMA 9/15/200 aligned.`
            : `Breakout retest held below ${pending.level.toFixed(2)} with EMA 9/15/200 aligned.`,
        }, symbol, paramsInput, dynamicStop(side, entryPrice, atrNow, breakoutStop));
        markTrade(entryBar.time);
        const opened = setups.at(-1)!;
        busyUntil = exitTime(bars, i + 1, opened);
        pending = null;
        continue;
      } else if (pending && breakoutFailed(bar, pending)) {
        pending = null;
      }
    }

    const detected = rangeAt(bars, i, indicators, params);
    const adxNow = indicators.adx[i];
    const rsi = indicators.rsi[i];
    if (adxNow == null || rsi == null) continue;

    if (detected) {
      active = { high: detected.high, low: detected.low, since: i };
    } else if (adxNow < params.adxRangeMax) {
      active = null;
    } else if (active && i - active.since > params.rangeLookback + params.retestWindow) {
      active = null;
    }

    if (!active || pending) continue;
    const range = active;
    const inside = bar.close > range.low && bar.close < range.high;

    if (inside && adxNow < params.adxRangeMax && canTrade(entryBar.time)) {
      if (rsi <= params.rsiBuyMax && bullishRejection(bar, range.low, range.high, zone, params.minWickBodyRatio)) {
        pushSetup(setups, {
          side: 'BUY',
          kind: 'RANGE',
          signalTime: bar.time,
          entryTime: entryBar.time,
          entryPrice,
          rangeHigh: range.high,
          rangeLow: range.low,
          reason: `Range buy at support ${range.low.toFixed(2)}. RSI ${rsi.toFixed(1)}, ADX ${adxNow.toFixed(1)}.`,
        }, symbol, paramsInput, dynamicStop('BUY', entryPrice, atrNow, range.low - atrNow * params.slBufferAtr));
        markTrade(entryBar.time);
        busyUntil = exitTime(bars, i + 1, setups.at(-1)!);
        continue;
      }
      if (rsi >= params.rsiSellMin && bearishRejection(bar, range.low, range.high, zone, params.minWickBodyRatio)) {
        pushSetup(setups, {
          side: 'SELL',
          kind: 'RANGE',
          signalTime: bar.time,
          entryTime: entryBar.time,
          entryPrice,
          rangeHigh: range.high,
          rangeLow: range.low,
          reason: `Range sell at resistance ${range.high.toFixed(2)}. RSI ${rsi.toFixed(1)}, ADX ${adxNow.toFixed(1)}.`,
        }, symbol, paramsInput, dynamicStop('SELL', entryPrice, atrNow, range.high + atrNow * params.slBufferAtr));
        markTrade(entryBar.time);
        busyUntil = exitTime(bars, i + 1, setups.at(-1)!);
        continue;
      }
    }

    if (adxNow < params.adxBreakoutMin || inside) continue;
    const emaUp = indicators.emaFast[i] > indicators.emaMid[i] && bar.close > indicators.emaSlow[i];
    const emaDown = indicators.emaFast[i] < indicators.emaMid[i] && bar.close < indicators.emaSlow[i];
    if (bar.close > range.high && emaUp) {
      pending = {
        side: 'BUY',
        level: range.high,
        rangeHigh: range.high,
        rangeLow: range.low,
        breakoutIndex: i,
        expireIndex: i + params.retestWindow,
      };
      active = null;
    } else if (bar.close < range.low && emaDown) {
      pending = {
        side: 'SELL',
        level: range.low,
        rangeHigh: range.high,
        rangeLow: range.low,
        breakoutIndex: i,
        expireIndex: i + params.retestWindow,
      };
      active = null;
    } else if (bar.close > range.high || bar.close < range.low) {
      active = null;
    }
  }

  return setups;
}

function exitTime(bars: PriceBar[], entryIndex: number, setup: SidewaysSetup): number {
  for (let i = entryIndex; i < bars.length; i += 1) {
    const bar = bars[i];
    const stop = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
    const target = setup.side === 'BUY' ? bar.high >= setup.takeProfit1 : bar.low <= setup.takeProfit1;
    if (stop || target) return bar.time;
  }
  return bars.at(-1)?.time ?? setup.entryTime;
}

export function simulateSidewaysTrades(
  bars: PriceBar[],
  setups: SidewaysSetup[],
  exitTarget: 'tp1' | 'tp2' = 'tp1',
): BacktestTrade[] {
  return setups.map((setup) => {
    const target = exitTarget === 'tp2' ? setup.takeProfit2 : setup.takeProfit1;
    let exitTimeAt = setup.entryTime;
    let exitPrice = setup.entryPrice;
    const start = bars.findIndex((bar) => bar.time >= setup.entryTime);
    for (let i = Math.max(start, 0); i < bars.length; i += 1) {
      const bar = bars[i];
      if (setup.fill === 'close' ? bar.time <= setup.entryTime : bar.time < setup.entryTime) continue;
      const stopHit = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
      const targetHit = setup.side === 'BUY' ? bar.high >= target : bar.low <= target;
      if (stopHit || targetHit) {
        exitTimeAt = bar.time;
        exitPrice = stopHit ? setup.stopLoss : target;
        break;
      }
    }
    if (exitPrice === setup.entryPrice && bars.length > 0) {
      const last = bars.at(-1)!;
      exitTimeAt = last.time;
      exitPrice = last.close;
    }
    const points = setup.side === 'BUY' ? exitPrice - setup.entryPrice : setup.entryPrice - exitPrice;
    return {
      side: setup.side,
      entryTime: setup.entryTime,
      entryPrice: setup.entryPrice,
      exitTime: exitTimeAt,
      exitPrice,
      points,
    };
  });
}

export function latestSidewaysRange(bars: PriceBar[], paramsInput: StrategyParams): SidewaysRange | null {
  const params = resolveSidewaysParams(paramsInput);
  const indicators = buildIndicators(bars, params);
  for (let i = bars.length - 1; i >= params.rangeLookback; i -= 1) {
    const range = rangeAt(bars, i, indicators, params);
    if (!range) continue;
    return {
      high: range.high,
      low: range.low,
      fromTime: bars[i - params.rangeLookback].time,
      toTime: bars[i - 1].time,
    };
  }
  return null;
}

export function sidewaysRsiPoints(bars: PriceBar[], paramsInput: StrategyParams): Array<{ time: number; value: number }> {
  const params = resolveSidewaysParams(paramsInput);
  const rsi = rsiSeries(bars.map((bar) => bar.close), params.rsiPeriod);
  return bars.flatMap((bar, index) => (rsi[index] == null ? [] : [{ time: bar.time, value: rsi[index] as number }]));
}

export function sidewaysEmaLines(bars: PriceBar[], paramsInput: StrategyParams) {
  const params = resolveSidewaysParams(paramsInput);
  const closes = bars.map((bar) => bar.close);
  return {
    fastPeriod: params.fastPeriod,
    midPeriod: params.midPeriod,
    slowPeriod: params.emaSlowPeriod,
    fast: emaSeries(closes, params.fastPeriod),
    mid: emaSeries(closes, params.midPeriod),
    slow: emaSeries(closes, params.emaSlowPeriod),
  };
}

export function evaluateSidewaysLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  mode?: SidewaysLevelMode;
}): { signal: TradeSignal; note?: string; entryPrice?: number; stopLoss?: number; takeProfit?: number } {
  const params = resolveSidewaysParams(input.params);
  const mode = input.mode ?? 'fixed';
  const needed = Math.max(params.rangeLookback, params.emaSlowPeriod, params.adxPeriod * 2) + 5;
  if (input.bars.length < needed) {
    const label = mode === 'zone' ? 'V2' : mode === 'atr' ? 'V3' : '';
    return {
      signal: 'HOLD',
      note: `Sideways + Breakout${label ? ` ${label}` : ''} is waiting for enough M5 candles (EMA 200).`,
    };
  }
  const setups = scanSidewaysBreakoutSetups(input.bars, input.params, input.symbol, mode);
  const lastBarTime = input.bars.at(-1)?.time ?? 0;
  const last = [...setups].reverse().find((setup) => setup.signalTime === lastBarTime || setup.entryTime === lastBarTime);
  if (!last) {
    return { signal: 'HOLD', note: 'No range rejection or breakout retest on the latest M5 candle.' };
  }
  return {
    signal: last.side,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
  };
}
