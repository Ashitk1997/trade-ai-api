import { priceDigits } from './chart-trade-levels.util';
import { capStopLossPointsDistance, GLOBAL_MAX_STOP_LOSS_POINTS } from './stop-loss-cap.util';
import { completedBars } from './smc/smc-detect';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import { isFxSpotSessionOpen, tradeOnSelectedDays } from './strategy-ist-calendar.util';
import { type GoldScalpSetup, resolveGoldScalpParams, type ScalpFrames } from './gold-scalping.strategy';
import { LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

export const GOLD_SCALP_M5_TF = SMC_PERIOD_SEC.M5 / 60;
export const GOLD_SCALP_M1_TF = 1;

export interface GoldScalpM5BarSet {
  m5: PriceBar[];
  m1: PriceBar[];
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

function clampStructuralStopLoss(
  side: 'BUY' | 'SELL',
  entry: number,
  structural: number,
  maxPoints: number,
  symbol: string,
): { stopLoss: number; capped: boolean } {
  const distance = side === 'BUY' ? entry - structural : structural - entry;
  if (distance <= maxPoints) return { stopLoss: structural, capped: false };
  const capped = side === 'BUY' ? entry - maxPoints : entry + maxPoints;
  return { stopLoss: roundPx(symbol, capped), capped: true };
}

function isRed(bar: PriceBar): boolean {
  return bar.close < bar.open;
}

function isGreen(bar: PriceBar): boolean {
  return bar.close > bar.open;
}

function candleMid(bar: PriceBar): number {
  return (bar.high + bar.low) / 2;
}

const M5_FRAMES: ScalpFrames = { signalSec: SMC_PERIOD_SEC.M5, stopSec: 60 };

function m1BarsInsideM5(signal: PriceBar, m1: PriceBar[], signalSec: number): PriceBar[] {
  const end = signal.time + signalSec;
  return m1.filter((bar) => bar.time >= signal.time && bar.time < end);
}

function stopFromM1(side: 'BUY' | 'SELL', m1Bar: PriceBar, buffer: number, symbol: string): number {
  return side === 'BUY'
    ? roundPx(symbol, m1Bar.low - buffer)
    : roundPx(symbol, m1Bar.high + buffer);
}

function tp1Anchor(side: 'BUY' | 'SELL', entry: number, signal: PriceBar): number {
  const mid = candleMid(signal);
  if (side === 'BUY') {
    if (mid > entry) return mid;
    const raw = Math.max(signal.close, mid);
    return raw > entry + 0.01 ? raw : Math.max(signal.high, entry + 0.5);
  }
  if (mid < entry) return mid;
  const raw = Math.min(signal.close, signal.low);
  return raw < entry - 0.01 ? raw : Math.min(signal.low, entry - 0.5);
}

function targetsFromMid(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  signal: PriceBar,
): { tp1: number; tp2: number; tp3: number } {
  const tp1Raw = tp1Anchor(side, entry, signal);
  const span = Math.abs(tp1Raw - entry);
  if (span < 0.01) {
    const bump = side === 'BUY' ? 5 : -5;
    return {
      tp1: roundPx(symbol, tp1Raw),
      tp2: roundPx(symbol, entry + bump * 2),
      tp3: roundPx(symbol, entry + bump * 3),
    };
  }
  const direction = side === 'BUY' ? 1 : -1;
  return {
    tp1: roundPx(symbol, tp1Raw),
    tp2: roundPx(symbol, entry + direction * span * 2),
    tp3: roundPx(symbol, entry + direction * span * 3),
  };
}

function latestM1AtOrBefore(time: number, m1: PriceBar[]): PriceBar | undefined {
  let latest: PriceBar | undefined;
  for (const bar of m1) {
    if (bar.time <= time) latest = bar;
    else break;
  }
  return latest;
}

export function assembleGoldScalpM5Setup(
  symbol: string,
  side: 'BUY' | 'SELL',
  signal: PriceBar,
  entryBar: PriceBar,
  m1: PriceBar[],
  params: StrategyParams | Record<string, number>,
  reason: string,
  frames: ScalpFrames = M5_FRAMES,
): GoldScalpSetup | null {
  const { slBufferPoints, maxStopLossPoints } = resolveGoldScalpParams(params);
  const m1Inside = m1BarsInsideM5(signal, m1, frames.signalSec);
  const slBar = m1Inside.at(-1) ?? latestM1AtOrBefore(signal.time + frames.signalSec - frames.stopSec, m1);
  if (!slBar) return null;

  const entry = roundPx(symbol, entryBar.open);
  const structuralSl = stopFromM1(side, slBar, slBufferPoints, symbol);
  const { stopLoss, capped } = clampStructuralStopLoss(side, entry, structuralSl, maxStopLossPoints, symbol);
  const mid = roundPx(symbol, candleMid(signal));
  const { tp1, tp2, tp3 } = targetsFromMid(symbol, side, entry, signal);
  if (side === 'BUY' && (stopLoss >= entry || tp1 <= entry)) return null;
  if (side === 'SELL' && (stopLoss <= entry || tp1 >= entry)) return null;

  const slNote = capped
    ? `SL capped at ${maxStopLossPoints} pt (M1 level was wider)`
    : `SL = M1 wick ± ${slBufferPoints} pt`;
  return {
    side,
    signalTime: signal.time,
    entryTime: entryBar.time,
    entryPrice: entry,
    stopLoss,
    takeProfit1: tp1,
    takeProfit2: tp2,
    takeProfit3: tp3,
    signalHigh: signal.high,
    signalLow: signal.low,
    signalOpen: signal.open,
    signalClose: signal.close,
    reason: `${reason} · entry next M5 open · TP = signal 50% (${mid}) · ${slNote}`,
  };
}

export function scanGoldScalpingM5Setups(
  m5: PriceBar[],
  m1: PriceBar[],
  params: StrategyParams | Record<string, number>,
  symbol: string,
  frames: ScalpFrames = M5_FRAMES,
): GoldScalpSetup[] {
  const setups: GoldScalpSetup[] = [];
  const cfg = resolveGoldScalpParams(params);
  const minM5 = cfg.requireConsecutiveH4 ? 3 : 2;
  if (m5.length < minM5 || m1.length < 4) return setups;

  for (let i = 0; i < m5.length - 1; i += 1) {
    const signal = m5[i];
    const entryBar = m5[i + 1];
    const prior = cfg.requireConsecutiveH4 ? m5[i - 1] : undefined;
    if (cfg.requireConsecutiveH4 && (i < 1 || !prior)) continue;

    let side: 'BUY' | 'SELL' | null = null;
    if (isRed(signal) && (!cfg.requireConsecutiveH4 || isRed(prior!))) side = 'SELL';
    else if (isGreen(signal) && (!cfg.requireConsecutiveH4 || isGreen(prior!))) side = 'BUY';
    else continue;

    const color = side === 'SELL' ? 'red M5' : 'green M5';
    const consecutive = cfg.requireConsecutiveH4 ? '2× ' : '';
    const setup = assembleGoldScalpM5Setup(symbol, side, signal, entryBar, m1, params, `${consecutive}${color} close`, frames);
    if (setup) setups.push(setup);
  }
  return setups;
}

export function isGoldScalpEntryM5Active(entryTime: number, nowSec = Math.floor(Date.now() / 1000)): boolean {
  return nowSec >= entryTime && nowSec < entryTime + SMC_PERIOD_SEC.M5;
}

function m5BarsForLiveScan(rawM5: PriceBar[], closed: PriceBar[], entryTime: number): PriceBar[] {
  if (closed.some((bar) => bar.time === entryTime)) return closed;
  const forming = rawM5.find((bar) => bar.time === entryTime);
  return forming ? [...closed, forming] : closed;
}

export async function loadGoldScalpM5BarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
): Promise<GoldScalpM5BarSet> {
  const [m5, m1] = await Promise.all([load(GOLD_SCALP_M5_TF, 1200), load(GOLD_SCALP_M1_TF, 6000)]);
  return { m5, m1 };
}

export function evaluateGoldScalpingM5Live(input: {
  symbol: string;
  params: StrategyParams;
  goldScalpM5Bars: GoldScalpM5BarSet;
  ask: number;
  bid: number;
  strategyId?: string;
}): LiveSignalEvaluation {
  const alertPrefix = input.strategyId?.trim() || 'GOLD_SCALP_M5';
  const now = Math.floor(Date.now() / 1000);
  if (!isFxSpotSessionOpen(now)) return { signal: 'HOLD', note: 'Weekend market break — no Gold Scalp M5 live signal (Sat–Sun IST).' };

  const m5Closed = completedBars(input.goldScalpM5Bars.m5, SMC_PERIOD_SEC.M5, now);
  const m1All = input.goldScalpM5Bars.m1;
  if (m1All.length < 4) return { signal: 'HOLD', note: 'Gold Scalping (M5) is waiting for M1 history.' };
  if (m5Closed.length < 1) {
    return { signal: 'HOLD', note: 'Waiting for the current M5 candle to close before choosing direction.' };
  }
  const signalBar = m5Closed.at(-1)!;
  const entryTime = signalBar.time + SMC_PERIOD_SEC.M5;
  if (!tradeOnSelectedDays(entryTime, 'ALL')) return { signal: 'HOLD', note: 'Entry M5 falls on weekend (backtest excludes Sat–Sun IST).' };
  if (now < entryTime) return { signal: 'HOLD', note: 'Signal M5 closed — waiting for next M5 open (backtest entry time).' };
  if (!isGoldScalpEntryM5Active(entryTime, now)) {
    return { signal: 'HOLD', note: 'Entry window for the next M5 candle ended — wait for the next M5 close.' };
  }

  const m5ForScan = m5BarsForLiveScan(input.goldScalpM5Bars.m5, m5Closed, entryTime);
  const setups = scanGoldScalpingM5Setups(m5ForScan, m1All, input.params, input.symbol);
  const fresh = setups.find((row) => row.signalTime === signalBar.time && row.entryTime === entryTime);
  if (!fresh) return { signal: 'HOLD', note: 'Latest M5 close is not a clear red (sell) or green (buy) candle.' };
  return {
    signal: fresh.side,
    alertKey: `${alertPrefix}:${fresh.signalTime}`,
    setupEntryTime: fresh.entryTime,
    note: fresh.reason,
    entryPrice: fresh.entryPrice,
    stopLoss: fresh.stopLoss,
    takeProfit: fresh.takeProfit1,
    takeProfit1: fresh.takeProfit1,
    takeProfit2: fresh.takeProfit2,
    takeProfit3: fresh.takeProfit3,
  };
}