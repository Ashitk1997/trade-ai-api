import { priceDigits } from './chart-trade-levels.util';
import { capStopLossPointsDistance, GLOBAL_MAX_STOP_LOSS_POINTS } from './stop-loss-cap.util';
import { completedBars } from './smc/smc-detect';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import { isFxSpotSessionOpen, tradeOnSelectedDays } from './strategy-ist-calendar.util';
import { LiveSignalEvaluation, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export const GOLD_SCALP_H4 = 16388;
export const GOLD_SCALP_H1 = 16385;

export interface GoldScalpBarSet {
  h4: PriceBar[];
  h1: PriceBar[];
}

export interface GoldScalpSetup {
  side: 'BUY' | 'SELL';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  signalHigh: number;
  signalLow: number;
  signalOpen: number;
  signalClose: number;
  reason: string;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

export function resolveGoldScalpParams(params: StrategyParams | Record<string, number>) {
  const read = (key: string, fallback: number) => {
    const value = params[key as keyof StrategyParams];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    slBufferPoints: Math.max(0.01, read('slBufferPoints', 1)),
    /** Structural H1 SL when within max pts; wider levels are capped at entry ± max. */
    maxStopLossPoints: capStopLossPointsDistance(read('stopLossPoints', GLOBAL_MAX_STOP_LOSS_POINTS)),
    /** 1 = signal H4 and prior H4 must share color (2× H4 confirm). */
    requireConsecutiveH4: read('requireConsecutiveH4', 0) >= 0.5,
  };
}

function clampStructuralStopLoss(
  side: 'BUY' | 'SELL',
  entry: number,
  structural: number,
  maxPoints: number,
  symbol: string,
): { stopLoss: number; capped: boolean } {
  const distance = side === 'BUY' ? entry - structural : structural - entry;
  if (distance <= maxPoints) {
    return { stopLoss: structural, capped: false };
  }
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

/** Candle lengths of the signal frame and of the smaller frame its SL is read from. */
export interface ScalpFrames {
  signalSec: number;
  stopSec: number;
}
const H4_FRAMES: ScalpFrames = { signalSec: SMC_PERIOD_SEC.H4, stopSec: SMC_PERIOD_SEC.H1 };

function h1BarsInsideH4(signal: PriceBar, h1: PriceBar[], signalSec: number): PriceBar[] {
  const start = signal.time;
  const end = start + signalSec;
  return h1.filter((bar) => bar.time >= start && bar.time < end);
}

function stopFromH1(side: 'BUY' | 'SELL', h1Bar: PriceBar, buffer: number, symbol: string): number {
  if (side === 'BUY') return roundPx(symbol, h1Bar.low - buffer);
  return roundPx(symbol, h1Bar.high + buffer);
}

function tp1Anchor(side: 'BUY' | 'SELL', entry: number, signal: PriceBar): number {
  const mid = candleMid(signal);
  if (side === 'BUY') {
    if (mid > entry) return mid;
    return Math.max(signal.close, mid);
  }
  if (mid < entry) return mid;
  return Math.min(signal.close, signal.low);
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
  const dir = side === 'BUY' ? 1 : -1;
  return {
    tp1: roundPx(symbol, tp1Raw),
    tp2: roundPx(symbol, entry + dir * span * 2),
    tp3: roundPx(symbol, entry + dir * span * 3),
  };
}

function latestH1AtOrBefore(time: number, h1: PriceBar[]): PriceBar | undefined {
  let pick: PriceBar | undefined;
  for (const bar of h1) {
    if (bar.time <= time) pick = bar;
    else break;
  }
  return pick;
}

export function assembleGoldScalpSetup(
  symbol: string,
  side: 'BUY' | 'SELL',
  signal: PriceBar,
  entryBar: PriceBar,
  h1: PriceBar[],
  params: StrategyParams | Record<string, number>,
  reason: string,
  frames: ScalpFrames = H4_FRAMES,
): GoldScalpSetup | null {
  const { slBufferPoints, maxStopLossPoints } = resolveGoldScalpParams(params);
  const h1Inside = h1BarsInsideH4(signal, h1, frames.signalSec);
  const slBar = h1Inside.at(-1) ?? latestH1AtOrBefore(signal.time + frames.signalSec - frames.stopSec, h1);
  if (!slBar) return null;

  const entry = roundPx(symbol, entryBar.open);
  const structuralSl = stopFromH1(side, slBar, slBufferPoints, symbol);
  const { stopLoss, capped } = clampStructuralStopLoss(side, entry, structuralSl, maxStopLossPoints, symbol);
  const mid = roundPx(symbol, candleMid(signal));
  const { tp1, tp2, tp3 } = targetsFromMid(symbol, side, entry, signal);

  if (side === 'BUY' && (stopLoss >= entry || tp1 <= entry)) return null;
  if (side === 'SELL' && (stopLoss <= entry || tp1 >= entry)) return null;

  const slNote = capped
    ? `SL capped at ${maxStopLossPoints} pt (H1 level was wider)`
    : `SL = H1 wick ± ${slBufferPoints} pt`;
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
    reason: `${reason} · entry next H4 open · TP = signal 50% (${mid}) · ${slNote}`,
  };
}

/** Same function backtest report uses (scan on H4+H1, entry = next H4 open). A backtest may put other candles in both, with their `frames`. */
export function scanGoldScalpingSetups(
  h4: PriceBar[],
  h1: PriceBar[],
  params: StrategyParams | Record<string, number>,
  symbol: string,
  frames: ScalpFrames = H4_FRAMES,
): GoldScalpSetup[] {
  const setups: GoldScalpSetup[] = [];
  const cfg = resolveGoldScalpParams(params);
  const minH4 = cfg.requireConsecutiveH4 ? 3 : 2;
  if (h4.length < minH4 || h1.length < 4) return setups;

  for (let i = 0; i < h4.length - 1; i += 1) {
    const signal = h4[i];
    const entryBar = h4[i + 1];
    const prior = cfg.requireConsecutiveH4 ? h4[i - 1] : undefined;
    if (cfg.requireConsecutiveH4 && (i < 1 || !prior)) continue;

    let side: 'BUY' | 'SELL' | null = null;
    if (isRed(signal) && (!cfg.requireConsecutiveH4 || isRed(prior!))) side = 'SELL';
    else if (isGreen(signal) && (!cfg.requireConsecutiveH4 || isGreen(prior!))) side = 'BUY';
    else continue;

    const color = side === 'SELL' ? 'red H4' : 'green H4';
    const consecutive = cfg.requireConsecutiveH4 ? '2× ' : '';
    const setup = assembleGoldScalpSetup(
      symbol,
      side,
      signal,
      entryBar,
      h1,
      params,
      `${consecutive}${color} close`,
      frames,
    );
    if (setup) setups.push(setup);
  }
  return setups;
}

/** Active while the entry H4 candle is open (backtest entry time = entryBar.open). */
export function isGoldScalpEntryH4Active(entryTime: number, nowSec = Math.floor(Date.now() / 1000)): boolean {
  return nowSec >= entryTime && nowSec < entryTime + SMC_PERIOD_SEC.H4;
}

function h4BarsForLiveScan(rawH4: PriceBar[], h4Closed: PriceBar[], entryTime: number): PriceBar[] {
  if (h4Closed.some((bar) => bar.time === entryTime)) return h4Closed;
  const forming = rawH4.find((bar) => bar.time === entryTime);
  if (forming) return [...h4Closed, forming];
  return h4Closed;
}

export async function loadGoldScalpBarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
): Promise<GoldScalpBarSet> {
  const [h4, h1] = await Promise.all([load(GOLD_SCALP_H4, 250), load(GOLD_SCALP_H1, 600)]);
  return { h4, h1 };
}

export function evaluateGoldScalpingLive(input: {
  symbol: string;
  params: StrategyParams;
  goldScalpBars: GoldScalpBarSet;
  ask: number;
  bid: number;
  strategyId?: string;
}): LiveSignalEvaluation {
  const alertPrefix = input.strategyId?.trim() || 'GOLD_SCALP';
  const now = Math.floor(Date.now() / 1000);
  if (!isFxSpotSessionOpen(now)) {
    return { signal: 'HOLD', note: 'Weekend market break — no Gold Scalp live signal (Sat–Sun IST).' };
  }
  const h4Closed = completedBars(input.goldScalpBars.h4, SMC_PERIOD_SEC.H4, now);
  const h1 = completedBars(input.goldScalpBars.h1, SMC_PERIOD_SEC.H1, now);
  if (h4Closed.length < 1 || h1.length < 4) {
    return { signal: 'HOLD', note: 'Gold Scalping is waiting for closed H4 and H1 candles.' };
  }
  const signalBar = h4Closed.at(-1)!;
  const entryTime = signalBar.time + SMC_PERIOD_SEC.H4;
  if (!tradeOnSelectedDays(entryTime, 'ALL')) {
    return { signal: 'HOLD', note: 'Entry H4 falls on weekend (backtest excludes Sat–Sun IST).' };
  }
  if (now < entryTime) {
    return { signal: 'HOLD', note: 'Signal H4 closed — waiting for next H4 open (backtest entry time).' };
  }
  if (!isGoldScalpEntryH4Active(entryTime, now)) {
    return {
      signal: 'HOLD',
      note: 'Entry H4 ended — same setup as backtest; wait for the next closed H4 (red → sell, green → buy).',
    };
  }
  const h4ForScan = h4BarsForLiveScan(input.goldScalpBars.h4, h4Closed, entryTime);
  const setups = scanGoldScalpingSetups(h4ForScan, h1, input.params, input.symbol);
  const fresh = setups.find((row) => row.signalTime === signalBar.time && row.entryTime === entryTime);
  if (!fresh) {
    return { signal: 'HOLD', note: 'Latest H4 close is not a clear red (sell) or green (buy) candle.' };
  }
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
