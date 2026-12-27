import { dateFormat } from './date-format.util';
import { buildTradeLevels } from './chart-trade-levels.util';
import { isIstMarketWeekend } from './strategy-ist-calendar.util';
import { BacktestTrade, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export interface MsmSetup {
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

export interface MsmParams {
  rangeCandles: number;
  breakoutMinPoints: number;
  sweepMinPoints: number;
  reclaimMinPoints: number;
  minBodyRatio: number;
  confirmMinBodyRatio: number;
  requireConfirmCandle: number;
  confirmPullbackMaxPoints: number;
  minRangePoints: number;
  maxRangePoints: number;
  cooldownBars: number;
  maxTradesPerDay: number;
  useEmaFilter: number;
  fastPeriod: number;
  slowPeriod: number;
  sessionLondonStart: number;
  sessionLondonEnd: number;
  sessionNyStart: number;
  sessionNyEnd: number;
  enableNySession: number;
}

function hourToMinutes(hour: number): number {
  const h = Math.floor(hour);
  return h * 60 + Math.round((hour - h) * 60);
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
  return minutes >= hourToMinutes(startHour) && minutes < hourToMinutes(endHour);
}

export function resolveMsmParams(params: StrategyParams | Record<string, number>): MsmParams {
  const read = (key: keyof MsmParams, fallback: number) => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    rangeCandles: Math.max(2, Math.floor(read('rangeCandles', 4))),
    breakoutMinPoints: Math.max(0.05, read('breakoutMinPoints', 0.35)),
    sweepMinPoints: Math.max(0.05, read('sweepMinPoints', 1.2)),
    reclaimMinPoints: Math.max(0.05, read('reclaimMinPoints', 0.7)),
    minBodyRatio: Math.min(0.95, Math.max(0.15, read('minBodyRatio', 0.45))),
    confirmMinBodyRatio: Math.min(0.95, Math.max(0.15, read('confirmMinBodyRatio', 0.4))),
    requireConfirmCandle: read('requireConfirmCandle', 1) >= 0.5 ? 1 : 0,
    confirmPullbackMaxPoints: Math.max(0.05, read('confirmPullbackMaxPoints', 0.35)),
    minRangePoints: Math.max(0.1, read('minRangePoints', 0.6)),
    maxRangePoints: Math.max(1, read('maxRangePoints', 6)),
    cooldownBars: Math.max(0, Math.floor(read('cooldownBars', 3))),
    maxTradesPerDay: Math.max(1, Math.floor(read('maxTradesPerDay', 5))),
    useEmaFilter: read('useEmaFilter', 1) >= 0.5 ? 1 : 0,
    fastPeriod: Math.max(2, Math.floor(read('fastPeriod', 9))),
    slowPeriod: Math.max(3, Math.floor(read('slowPeriod', 21))),
    sessionLondonStart: read('sessionLondonStart', 12.5),
    sessionLondonEnd: read('sessionLondonEnd', 16.5),
    sessionNyStart: read('sessionNyStart', 18.5),
    sessionNyEnd: read('sessionNyEnd', 22.5),
    enableNySession: read('enableNySession', 1) >= 0.5 ? 1 : 0,
  };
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

function bodyRatio(bar: PriceBar): number {
  const range = bar.high - bar.low;
  if (range <= 0) return 0;
  return Math.abs(bar.close - bar.open) / range;
}

function emaTrend(closes: number[], index: number, params: MsmParams): 'BULL' | 'BEAR' | 'FLAT' {
  if (!params.useEmaFilter) return 'FLAT';
  const slow = Math.max(params.fastPeriod + 1, params.slowPeriod);
  if (index < slow) return 'FLAT';
  const fast = emaSeries(closes, params.fastPeriod);
  const slowEma = emaSeries(closes, slow);
  if (fast[index] > slowEma[index]) return 'BULL';
  if (fast[index] < slowEma[index]) return 'BEAR';
  return 'FLAT';
}

function allowsBuyTrend(trend: 'BULL' | 'BEAR' | 'FLAT', params: MsmParams): boolean {
  if (!params.useEmaFilter) return true;
  return trend === 'BULL';
}

function allowsSellTrend(trend: 'BULL' | 'BEAR' | 'FLAT', params: MsmParams): boolean {
  if (!params.useEmaFilter) return true;
  return trend === 'BEAR';
}

function rangeWidthOk(rangeHigh: number, rangeLow: number, params: MsmParams): boolean {
  const width = rangeHigh - rangeLow;
  return width >= params.minRangePoints && width <= params.maxRangePoints;
}

/** Confirm candle must hold breakout / validate rejection before entry on the next bar. */
function confirmBreakoutBuy(signal: PriceBar, confirm: PriceBar, rangeHigh: number, params: MsmParams): boolean {
  if (bodyRatio(confirm) < params.confirmMinBodyRatio) return false;
  if (confirm.close <= confirm.open) return false;
  const holdFloor = rangeHigh + params.breakoutMinPoints - params.confirmPullbackMaxPoints;
  if (confirm.low < holdFloor) return false;
  return confirm.close > rangeHigh + params.breakoutMinPoints && confirm.close >= signal.close;
}

function confirmBreakoutSell(signal: PriceBar, confirm: PriceBar, rangeLow: number, params: MsmParams): boolean {
  if (bodyRatio(confirm) < params.confirmMinBodyRatio) return false;
  if (confirm.close >= confirm.open) return false;
  const holdCeil = rangeLow - params.breakoutMinPoints + params.confirmPullbackMaxPoints;
  if (confirm.high > holdCeil) return false;
  return confirm.close < rangeLow - params.breakoutMinPoints && confirm.close <= signal.close;
}

function confirmRejectionSell(signal: PriceBar, confirm: PriceBar, rangeHigh: number, rangeLow: number, params: MsmParams): boolean {
  if (bodyRatio(confirm) < params.confirmMinBodyRatio) return false;
  if (confirm.close >= confirm.open) return false;
  if (confirm.close > rangeHigh - params.reclaimMinPoints * 0.5) return false;
  if (confirm.close < rangeLow) return false;
  if (confirm.high > signal.high + params.sweepMinPoints * 0.25) return false;
  return confirm.close < rangeHigh;
}

function confirmRejectionBuy(signal: PriceBar, confirm: PriceBar, rangeHigh: number, rangeLow: number, params: MsmParams): boolean {
  if (bodyRatio(confirm) < params.confirmMinBodyRatio) return false;
  if (confirm.close <= confirm.open) return false;
  if (confirm.close < rangeLow + params.reclaimMinPoints * 0.5) return false;
  if (confirm.close > rangeHigh) return false;
  if (confirm.low < signal.low - params.sweepMinPoints * 0.25) return false;
  return confirm.close > rangeLow;
}

function pushSetup(
  setups: MsmSetup[],
  payload: Omit<MsmSetup, 'takeProfit3'> & { takeProfit3?: number },
  symbol: string,
  params: StrategyParams,
) {
  const levels = buildTradeLevels(symbol, payload.side, payload.entryPrice, params);
  setups.push({
    ...payload,
    entryPrice: levels.entry,
    stopLoss: levels.stopLoss,
    takeProfit1: levels.takeProfit1,
    takeProfit2: levels.takeProfit2,
    takeProfit3: levels.takeProfit3 ?? levels.takeProfit2,
  });
}

function scanSession(
  sessionBars: PriceBar[],
  params: MsmParams,
  strategyParams: StrategyParams,
  symbol: string,
  sessionLabel: string,
): MsmSetup[] {
  const minTail = params.requireConfirmCandle ? 3 : 2;
  if (sessionBars.length < params.rangeCandles + minTail) return [];
  const rangeSlice = sessionBars.slice(0, params.rangeCandles);
  const rangeHigh = Math.max(...rangeSlice.map((bar) => bar.high));
  const rangeLow = Math.min(...rangeSlice.map((bar) => bar.low));
  if (!rangeWidthOk(rangeHigh, rangeLow, params)) return [];
  const closes = sessionBars.map((bar) => bar.close);
  const setups: MsmSetup[] = [];
  let tradesToday = 0;
  let busyUntilIndex = params.rangeCandles - 1;
  const lastIndex = sessionBars.length - (params.requireConfirmCandle ? 2 : 1);

  for (let i = params.rangeCandles; i <= lastIndex; i += 1) {
    if (i <= busyUntilIndex) continue;
    if (tradesToday >= params.maxTradesPerDay) break;

    const bar = sessionBars[i];
    const confirmBar = params.requireConfirmCandle ? sessionBars[i + 1] : bar;
    const entryBar = params.requireConfirmCandle ? sessionBars[i + 2] : sessionBars[i + 1];
    const trendSignal = emaTrend(closes, i, params);
    const trendConfirm = params.requireConfirmCandle ? emaTrend(closes, i + 1, params) : trendSignal;

    const sellRejectionSignal =
      bodyRatio(bar) >= params.minBodyRatio
      && bar.high > rangeHigh + params.sweepMinPoints
      && bar.close < rangeHigh - params.reclaimMinPoints
      && bar.close < bar.open
      && allowsSellTrend(trendSignal, params);

    const buyRejectionSignal =
      bodyRatio(bar) >= params.minBodyRatio
      && bar.low < rangeLow - params.sweepMinPoints
      && bar.close > rangeLow + params.reclaimMinPoints
      && bar.close > bar.open
      && allowsBuyTrend(trendSignal, params);

    if (sellRejectionSignal) {
      const confirmed = !params.requireConfirmCandle
        || (
          confirmRejectionSell(bar, confirmBar, rangeHigh, rangeLow, params)
          && allowsSellTrend(trendConfirm, params)
        );
      if (confirmed) {
        pushSetup(
          setups,
          {
            side: 'SELL',
            signalTime: bar.time,
            entryTime: entryBar.time,
            entryPrice: entryBar.open,
            stopLoss: 0,
            takeProfit1: 0,
            takeProfit2: 0,
            rangeHigh,
            rangeLow,
            reason: `${sessionLabel}: confirmed sweep-reclaim (fade).`,
          },
          symbol,
          strategyParams,
        );
        tradesToday += 1;
        busyUntilIndex = i + params.cooldownBars + (params.requireConfirmCandle ? 1 : 0);
        continue;
      }
    }

    if (buyRejectionSignal) {
      const confirmed = !params.requireConfirmCandle
        || (
          confirmRejectionBuy(bar, confirmBar, rangeHigh, rangeLow, params)
          && allowsBuyTrend(trendConfirm, params)
        );
      if (confirmed) {
        pushSetup(
          setups,
          {
            side: 'BUY',
            signalTime: bar.time,
            entryTime: entryBar.time,
            entryPrice: entryBar.open,
            stopLoss: 0,
            takeProfit1: 0,
            takeProfit2: 0,
            rangeHigh,
            rangeLow,
            reason: `${sessionLabel}: confirmed sweep-reclaim (fade).`,
          },
          symbol,
          strategyParams,
        );
        tradesToday += 1;
        busyUntilIndex = i + params.cooldownBars + (params.requireConfirmCandle ? 1 : 0);
        continue;
      }
    }

    const buyBreak =
      bodyRatio(bar) >= params.minBodyRatio
      && bar.close > rangeHigh + params.breakoutMinPoints
      && bar.close > bar.open
      && allowsBuyTrend(trendSignal, params);
    const sellBreak =
      bodyRatio(bar) >= params.minBodyRatio
      && bar.close < rangeLow - params.breakoutMinPoints
      && bar.close < bar.open
      && allowsSellTrend(trendSignal, params);

    if (buyBreak) {
      const confirmed = !params.requireConfirmCandle
        || (confirmBreakoutBuy(bar, confirmBar, rangeHigh, params) && allowsBuyTrend(trendConfirm, params));
      if (confirmed) {
        pushSetup(
          setups,
          {
            side: 'BUY',
            signalTime: bar.time,
            entryTime: entryBar.time,
            entryPrice: entryBar.open,
            stopLoss: 0,
            takeProfit1: 0,
            takeProfit2: 0,
            rangeHigh,
            rangeLow,
            reason: `${sessionLabel}: confirmed breakout above micro range.`,
          },
          symbol,
          strategyParams,
        );
        tradesToday += 1;
        busyUntilIndex = i + params.cooldownBars + (params.requireConfirmCandle ? 1 : 0);
        continue;
      }
    }
    if (sellBreak) {
      const confirmed = !params.requireConfirmCandle
        || (confirmBreakoutSell(bar, confirmBar, rangeLow, params) && allowsSellTrend(trendConfirm, params));
      if (confirmed) {
        pushSetup(
          setups,
          {
            side: 'SELL',
            signalTime: bar.time,
            entryTime: entryBar.time,
            entryPrice: entryBar.open,
            stopLoss: 0,
            takeProfit1: 0,
            takeProfit2: 0,
            rangeHigh,
            rangeLow,
            reason: `${sessionLabel}: confirmed breakdown below micro range.`,
          },
          symbol,
          strategyParams,
        );
        tradesToday += 1;
        busyUntilIndex = i + params.cooldownBars + (params.requireConfirmCandle ? 1 : 0);
      }
    }
  }
  return setups;
}

export function scanMsmSetups(bars: PriceBar[], paramsInput: StrategyParams, symbol = 'XAUUSD'): MsmSetup[] {
  const params = resolveMsmParams(paramsInput);
  const strategyParams = paramsInput;
  const byDay = new Map<string, PriceBar[]>();
  for (const bar of bars) {
    const key = istDateKey(bar.time);
    const bucket = byDay.get(key) ?? [];
    bucket.push(bar);
    byDay.set(key, bucket);
  }

  const all: MsmSetup[] = [];
  for (const dayBars of byDay.values()) {
    if (!dayBars.length) continue;
    dayBars.sort((a, b) => a.time - b.time);
    if (isIstMarketWeekend(dayBars[0].time)) continue;
    const london = dayBars.filter((bar) => inWindow(istMinutes(bar.time), params.sessionLondonStart, params.sessionLondonEnd));
    all.push(...scanSession(london, params, strategyParams, symbol, 'London'));
    if (params.enableNySession) {
      const ny = dayBars.filter((bar) => inWindow(istMinutes(bar.time), params.sessionNyStart, params.sessionNyEnd));
      all.push(...scanSession(ny, params, strategyParams, symbol, 'NY overlap'));
    }
  }
  return all.sort((a, b) => a.entryTime - b.entryTime);
}

export function simulateMsmTrades(bars: PriceBar[], setups: MsmSetup[], exitTarget: 'tp1' | 'tp2' = 'tp1'): BacktestTrade[] {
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

export function evaluateMsmLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
}): { signal: TradeSignal; note?: string; entryPrice?: number; stopLoss?: number; takeProfit?: number } {
  if (input.bars.length < 30) {
    return { signal: 'HOLD', note: 'MSM scalp needs more closed session candles (use M1/M5).' };
  }
  const setups = scanMsmSetups(input.bars, input.params, input.symbol);
  const lastBarTime = input.bars.at(-1)?.time ?? 0;
  const last = setups.filter(
    (setup) => setup.entryTime === lastBarTime || setup.signalTime === lastBarTime,
  ).at(-1);
  if (!last) {
    return { signal: 'HOLD', note: 'No confirmed MSM setup on the latest closed candle.' };
  }
  return {
    signal: last.side,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
  };
}
