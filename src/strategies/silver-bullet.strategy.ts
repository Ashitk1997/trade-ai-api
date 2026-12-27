import { dateFormat } from './date-format.util';
import { priceDigits } from './chart-trade-levels.util';
import { BacktestTrade, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export interface SilverBulletParams {
  silverStart: number;
  silverEnd: number;
  priorSessionStart: number;
  mssBars: number;
  fvgMinPoints: number;
  slBufferPoints: number;
  rewardMultiple: number;
  maxTradesPerDay: number;
}

export interface SilverBulletSetup {
  side: 'BUY' | 'SELL';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  sweepLevel: number;
  fvgLower: number;
  fvgUpper: number;
  reason: string;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

export function resolveSilverBulletParams(params: StrategyParams | Record<string, number>): SilverBulletParams {
  const read = (key: keyof SilverBulletParams, fallback: number) => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    silverStart: read('silverStart', 18.5),
    silverEnd: read('silverEnd', 19.5),
    priorSessionStart: read('priorSessionStart', 5.5),
    mssBars: Math.max(1, Math.floor(read('mssBars', 6))),
    fvgMinPoints: Math.max(0.01, read('fvgMinPoints', 0.2)),
    slBufferPoints: Math.max(0, read('slBufferPoints', 0.3)),
    rewardMultiple: Math.max(1, read('rewardMultiple', 2)),
    maxTradesPerDay: Math.max(1, Math.floor(read('maxTradesPerDay', 2))),
  };
}

function istParts(unixSec: number): { day: string; minutes: number } {
  const parts = dateFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(new Date(unixSec * 1000));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const hour = Number(pick('hour'));
  const minute = Number(pick('minute'));
  return {
    day: `${pick('year')}-${pick('month')}-${pick('day')}`,
    minutes: hour * 60 + minute,
  };
}

function hourToMinutes(hour: number): number {
  const whole = Math.floor(hour);
  return whole * 60 + Math.round((hour - whole) * 60);
}

function inWindow(minutes: number, startHour: number, endHour: number): boolean {
  return minutes >= hourToMinutes(startHour) && minutes < hourToMinutes(endHour);
}

function bearishGap(first: PriceBar, third: PriceBar): { lower: number; upper: number } | null {
  if (third.high >= first.low) return null;
  return { lower: third.high, upper: first.low };
}

function bullishGap(first: PriceBar, third: PriceBar): { lower: number; upper: number } | null {
  if (third.low <= first.high) return null;
  return { lower: first.high, upper: third.low };
}

function buildLevels(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  stop: number,
  reward: number,
) {
  const entryPx = roundPx(symbol, entry);
  const stopPx = roundPx(symbol, stop);
  const risk = side === 'BUY' ? entryPx - stopPx : stopPx - entryPx;
  const target = side === 'BUY' ? entryPx + risk * reward : entryPx - risk * reward;
  return {
    entry: entryPx,
    stopLoss: stopPx,
    takeProfit1: roundPx(symbol, target),
    takeProfit2: roundPx(symbol, side === 'BUY' ? entryPx + risk * (reward + 1) : entryPx - risk * (reward + 1)),
    takeProfit3: roundPx(symbol, side === 'BUY' ? entryPx + risk * (reward + 2) : entryPx - risk * (reward + 2)),
    risk,
  };
}

function findSetup(
  windowBars: PriceBar[],
  sweepIndex: number,
  side: 'BUY' | 'SELL',
  level: number,
  params: SilverBulletParams,
  symbol: string,
): SilverBulletSetup | null {
  const sweep = windowBars[sweepIndex];
  let extreme = side === 'SELL' ? sweep.high : sweep.low;
  let mssIndex = -1;
  const lastMss = Math.min(windowBars.length - 1, sweepIndex + params.mssBars - 1);
  for (let j = sweepIndex; j <= lastMss; j += 1) {
    const bar = windowBars[j];
    if (side === 'SELL') extreme = Math.max(extreme, bar.high);
    else extreme = Math.min(extreme, bar.low);
    const shifted = side === 'SELL'
      ? bar.close < level && bar.close < bar.open
      : bar.close > level && bar.close > bar.open;
    if (shifted) {
      mssIndex = j;
      break;
    }
  }
  if (mssIndex < 0) return null;

  for (let k = Math.max(2, mssIndex); k < windowBars.length; k += 1) {
    const gap = side === 'SELL'
      ? bearishGap(windowBars[k - 2], windowBars[k])
      : bullishGap(windowBars[k - 2], windowBars[k]);
    if (!gap || gap.upper - gap.lower < params.fvgMinPoints) continue;

    for (let m = k + 1; m < windowBars.length; m += 1) {
      const bar = windowBars[m];
      const entry = side === 'SELL'
        ? (bar.open > gap.upper ? null : bar.open < gap.lower ? (bar.high >= gap.lower ? gap.lower : null) : bar.open)
        : (bar.open < gap.lower ? null : bar.open > gap.upper ? (bar.low <= gap.upper ? gap.upper : null) : bar.open);
      if (entry == null) continue;
      const stop = side === 'SELL' ? extreme + params.slBufferPoints : extreme - params.slBufferPoints;
      const levels = buildLevels(symbol, side, entry, stop, params.rewardMultiple);
      if (!(levels.risk > 0)) continue;
      return {
        side,
        signalTime: bar.time,
        entryTime: bar.time,
        entryPrice: levels.entry,
        stopLoss: levels.stopLoss,
        takeProfit1: levels.takeProfit1,
        takeProfit2: levels.takeProfit2,
        takeProfit3: levels.takeProfit3,
        sweepLevel: roundPx(symbol, extreme),
        fvgLower: roundPx(symbol, gap.lower),
        fvgUpper: roundPx(symbol, gap.upper),
        reason: side === 'SELL'
          ? `Silver Bullet sell. Buy-side sweep ${extreme.toFixed(2)}, bearish shift, FVG retest.`
          : `Silver Bullet buy. Sell-side sweep ${extreme.toFixed(2)}, bullish shift, FVG retest.`,
      };
    }
  }
  return null;
}

export function scanSilverBulletSetups(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  symbol = 'XAUUSD',
): SilverBulletSetup[] {
  const params = resolveSilverBulletParams(paramsInput);
  const byDay = new Map<string, PriceBar[]>();
  for (const bar of bars) {
    const { day } = istParts(bar.time);
    const bucket = byDay.get(day) ?? [];
    bucket.push(bar);
    byDay.set(day, bucket);
  }

  const setups: SilverBulletSetup[] = [];
  for (const dayBars of byDay.values()) {
    dayBars.sort((a, b) => a.time - b.time);
    const prior = dayBars.filter((bar) => inWindow(istParts(bar.time).minutes, params.priorSessionStart, params.silverStart));
    const windowBars = dayBars.filter((bar) => inWindow(istParts(bar.time).minutes, params.silverStart, params.silverEnd));
    if (prior.length < 8 || windowBars.length < 4) continue;
    const priorHigh = Math.max(...prior.map((bar) => bar.high));
    const priorLow = Math.min(...prior.map((bar) => bar.low));
    let trades = 0;
    let sold = false;
    let bought = false;

    for (let i = 0; i < windowBars.length && trades < params.maxTradesPerDay; i += 1) {
      const bar = windowBars[i];
      if (!sold && bar.high > priorHigh) {
        const setup = findSetup(windowBars, i, 'SELL', priorHigh, params, symbol);
        if (setup) {
          setups.push(setup);
          sold = true;
          trades += 1;
        }
      }
      if (!bought && bar.low < priorLow && trades < params.maxTradesPerDay) {
        const setup = findSetup(windowBars, i, 'BUY', priorLow, params, symbol);
        if (setup) {
          setups.push(setup);
          bought = true;
          trades += 1;
        }
      }
    }
  }
  return setups.sort((a, b) => a.entryTime - b.entryTime);
}

export function simulateSilverBulletTrades(bars: PriceBar[], setups: SilverBulletSetup[]): BacktestTrade[] {
  return setups.map((setup) => {
    let exitTime = setup.entryTime;
    let exitPrice = setup.entryPrice;
    const start = bars.findIndex((bar) => bar.time >= setup.entryTime);
    for (let i = Math.max(start, 0); i < bars.length; i += 1) {
      const bar = bars[i];
      if (bar.time < setup.entryTime) continue;
      const stopHit = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
      const targetHit = setup.side === 'BUY' ? bar.high >= setup.takeProfit1 : bar.low <= setup.takeProfit1;
      if (bar.time === setup.entryTime && !stopHit && !targetHit) continue;
      if (stopHit || targetHit) {
        exitTime = bar.time;
        exitPrice = stopHit ? setup.stopLoss : setup.takeProfit1;
        break;
      }
    }
    if (exitPrice === setup.entryPrice && bars.length > 0) {
      const last = bars.at(-1)!;
      exitTime = last.time;
      exitPrice = last.close;
    }
    const points = setup.side === 'BUY' ? exitPrice - setup.entryPrice : setup.entryPrice - exitPrice;
    return {
      side: setup.side,
      entryTime: setup.entryTime,
      entryPrice: setup.entryPrice,
      exitTime,
      exitPrice,
      points,
    };
  });
}

export function evaluateSilverBulletLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
}): { signal: TradeSignal; note?: string; entryPrice?: number; stopLoss?: number; takeProfit?: number } {
  if (input.bars.length < 40) {
    return { signal: 'HOLD', note: 'Silver Bullet is waiting for the Asia and London candles before 6:30pm IST.' };
  }
  const setups = scanSilverBulletSetups(input.bars, input.params, input.symbol);
  const lastBarTime = input.bars.at(-1)?.time ?? 0;
  const last = [...setups].reverse().find((setup) => setup.entryTime === lastBarTime);
  if (!last) {
    return { signal: 'HOLD', note: 'No Silver Bullet sweep, shift, and FVG retest in the 6:30–7:30pm IST window.' };
  }
  return {
    signal: last.side,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
  };
}
