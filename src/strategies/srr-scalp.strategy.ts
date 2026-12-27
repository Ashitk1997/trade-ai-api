import { dateFormat } from './date-format.util';
import { buildTradeLevels, priceDigits } from './chart-trade-levels.util';
import { isIstMarketWeekend } from './strategy-ist-calendar.util';
import { BacktestTrade, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export interface SrrParams {
  rangeCandles: number;
  sweepMinPoints: number;
  reclaimMinPoints: number;
  minBodyRatio: number;
  slBufferPoints: number;
  maxTradesPerDay: number;
  sessionLondonStart: number;
  sessionLondonEnd: number;
  sessionNyStart: number;
  sessionNyEnd: number;
  enableNySession: number;
}

export interface SrrSetup {
  side: 'BUY' | 'SELL';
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
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

function hourToMinutes(hour: number): number {
  const h = Math.floor(hour);
  const fractional = hour - h;
  return h * 60 + Math.round(fractional * 60);
}

export function resolveSrrParams(params: StrategyParams | Record<string, number>): SrrParams {
  const read = (key: keyof SrrParams, fallback: number) => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    rangeCandles: Math.max(2, Math.floor(read('rangeCandles', 6))),
    sweepMinPoints: Math.max(0.1, read('sweepMinPoints', 2)),
    reclaimMinPoints: Math.max(0.1, read('reclaimMinPoints', 1)),
    minBodyRatio: Math.min(0.95, Math.max(0.2, read('minBodyRatio', 0.5))),
    slBufferPoints: Math.max(0.01, read('slBufferPoints', 0.5)),
    maxTradesPerDay: Math.max(1, Math.floor(read('maxTradesPerDay', 4))),
    sessionLondonStart: read('sessionLondonStart', 12.5),
    sessionLondonEnd: read('sessionLondonEnd', 16.5),
    sessionNyStart: read('sessionNyStart', 19),
    sessionNyEnd: read('sessionNyEnd', 23),
    enableNySession: read('enableNySession', 1) >= 0.5 ? 1 : 0,
  };
}

function istDateKey(unixSec: number): string {
  return dateFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(unixSec * 1000));
}

function istMinutes(unixSec: number): number {
  const parts = dateFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(new Date(unixSec * 1000));
  const h = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

function inWindow(minutes: number, startHour: number, endHour: number): boolean {
  const start = hourToMinutes(startHour);
  const end = hourToMinutes(endHour);
  return minutes >= start && minutes < end;
}

function bodyRatio(bar: PriceBar): number {
  const range = bar.high - bar.low;
  if (range <= 0) return 0;
  return Math.abs(bar.close - bar.open) / range;
}

/** Stop uses My setup / catalog stopLossPoints (same as chart & other strategies). */
function stopFromRisk(levels: ReturnType<typeof buildTradeLevels>): number {
  return levels.stopLoss;
}

function scanSession(
  sessionBars: PriceBar[],
  params: SrrParams,
  symbol: string,
  sessionLabel: string,
): SrrSetup[] {
  if (sessionBars.length < params.rangeCandles + 2) return [];
  const rangeSlice = sessionBars.slice(0, params.rangeCandles);
  const rangeHigh = Math.max(...rangeSlice.map((bar) => bar.high));
  const rangeLow = Math.min(...rangeSlice.map((bar) => bar.low));
  const setups: SrrSetup[] = [];
  let tradesToday = 0;
  let busyUntil = -1;

  for (let i = params.rangeCandles; i < sessionBars.length - 1; i += 1) {
    const bar = sessionBars[i];
    if (bar.time <= busyUntil) continue;
    if (tradesToday >= params.maxTradesPerDay) break;

    const entryBar = sessionBars[i + 1];
    const bodyOk = bodyRatio(bar) >= params.minBodyRatio;
    if (!bodyOk) continue;

    const sellSweep = bar.high > rangeHigh + params.sweepMinPoints;
    const sellReclaim = bar.close < rangeHigh - params.reclaimMinPoints;
    const sellBear = bar.close < bar.open;
    if (sellSweep && sellReclaim && sellBear) {
      const entry = entryBar.open;
      const levels = buildTradeLevels(symbol, 'SELL', entry, params);
      const stopLoss = stopFromRisk(levels);
      setups.push({
        side: 'SELL',
        signalTime: bar.time,
        entryTime: entryBar.time,
        entryPrice: levels.entry,
        stopLoss,
        takeProfit1: levels.takeProfit1,
        takeProfit2: levels.takeProfit2,
        takeProfit3: levels.takeProfit3 ?? levels.takeProfit2,
        rangeHigh,
        rangeLow,
        reason: `${sessionLabel}: sweep above range ${rangeHigh.toFixed(2)} and bearish reclaim.`,
      });
      tradesToday += 1;
      busyUntil = entryBar.time;
      continue;
    }

    const buySweep = bar.low < rangeLow - params.sweepMinPoints;
    const buyReclaim = bar.close > rangeLow + params.reclaimMinPoints;
    const buyBull = bar.close > bar.open;
    if (buySweep && buyReclaim && buyBull) {
      const entry = entryBar.open;
      const levels = buildTradeLevels(symbol, 'BUY', entry, params);
      const stopLoss = stopFromRisk(levels);
      setups.push({
        side: 'BUY',
        signalTime: bar.time,
        entryTime: entryBar.time,
        entryPrice: levels.entry,
        stopLoss,
        takeProfit1: levels.takeProfit1,
        takeProfit2: levels.takeProfit2,
        takeProfit3: levels.takeProfit3 ?? levels.takeProfit2,
        rangeHigh,
        rangeLow,
        reason: `${sessionLabel}: sweep below range ${rangeLow.toFixed(2)} and bullish reclaim.`,
      });
      tradesToday += 1;
      busyUntil = entryBar.time;
    }
  }
  return setups;
}

export function scanSrrSetups(bars: PriceBar[], paramsInput: StrategyParams, symbol = 'XAUUSD'): SrrSetup[] {
  const params = resolveSrrParams(paramsInput);
  const byDay = new Map<string, PriceBar[]>();
  for (const bar of bars) {
    const key = istDateKey(bar.time);
    const bucket = byDay.get(key) ?? [];
    bucket.push(bar);
    byDay.set(key, bucket);
  }

  const all: SrrSetup[] = [];
  for (const dayBars of byDay.values()) {
    if (!dayBars.length) continue;
    dayBars.sort((a, b) => a.time - b.time);
    if (isIstMarketWeekend(dayBars[0].time)) continue;
    const london = dayBars.filter((bar) => inWindow(istMinutes(bar.time), params.sessionLondonStart, params.sessionLondonEnd));
    all.push(...scanSession(london, params, symbol, 'London'));
    if (params.enableNySession) {
      const ny = dayBars.filter((bar) => inWindow(istMinutes(bar.time), params.sessionNyStart, params.sessionNyEnd));
      all.push(...scanSession(ny, params, symbol, 'New York'));
    }
  }
  return all.sort((a, b) => a.entryTime - b.entryTime);
}

export function simulateSrrTrades(bars: PriceBar[], setups: SrrSetup[], exitTarget: 'tp1' | 'tp2' = 'tp1'): BacktestTrade[] {
  const trades: BacktestTrade[] = [];
  for (const setup of setups) {
    const target = exitTarget === 'tp2' ? setup.takeProfit2 : setup.takeProfit1;
    let exitTime = setup.entryTime;
    let exitPrice = setup.entryPrice;
    const start = bars.findIndex((bar) => bar.time >= setup.entryTime);
    for (let i = Math.max(start, 0); i < bars.length; i += 1) {
      const bar = bars[i];
      if (bar.time < setup.entryTime) continue;
      const stopHit = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
      const targetHit = setup.side === 'BUY' ? bar.high >= target : bar.low <= target;
      if (stopHit || targetHit) {
        exitTime = bar.time;
        exitPrice = stopHit ? setup.stopLoss : target;
        break;
      }
    }
    if (exitPrice === setup.entryPrice && bars.length > 0) {
      const last = bars.at(-1)!;
      exitTime = last.time;
      exitPrice = last.close;
    }
    const points = setup.side === 'BUY' ? exitPrice - setup.entryPrice : setup.entryPrice - exitPrice;
    trades.push({
      side: setup.side,
      entryTime: setup.entryTime,
      entryPrice: setup.entryPrice,
      exitTime,
      exitPrice,
      points,
    });
  }
  return trades;
}

export function evaluateSrrLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  ask: number;
  bid: number;
}): { signal: TradeSignal; note?: string; entryPrice?: number; stopLoss?: number; takeProfit?: number } {
  if (input.bars.length < 20) {
    return { signal: 'HOLD', note: 'SRR scalp needs more closed M5 candles.' };
  }
  const setups = scanSrrSetups(input.bars, input.params, input.symbol);
  const lastBarTime = input.bars.at(-1)?.time ?? 0;
  const last = setups.find((setup) => setup.signalTime === lastBarTime || setup.entryTime === lastBarTime);
  if (!last) {
    return { signal: 'HOLD', note: 'No SRR rejection on the latest closed candle.' };
  }
  return {
    signal: last.side,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
  };
}
