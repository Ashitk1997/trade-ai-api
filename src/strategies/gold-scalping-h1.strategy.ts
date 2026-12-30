import { priceDigits } from './chart-trade-levels.util';
import { capStopLossPointsDistance, GLOBAL_MAX_STOP_LOSS_POINTS } from './stop-loss-cap.util';
import { evaluateGoldScalpLive } from './gold-scalp-live';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import { type GoldScalpSetup, resolveGoldScalpParams, type ScalpFrames } from './gold-scalping.strategy';
import { LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

export const GOLD_SCALP_H1_TF = 16385;
export const GOLD_SCALP_M15_TF = 15;

export interface GoldScalpH1BarSet {
  h1: PriceBar[];
  m15: PriceBar[];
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

const H1_FRAMES: ScalpFrames = { signalSec: SMC_PERIOD_SEC.H1, stopSec: SMC_PERIOD_SEC.M15 };

function m15BarsInsideH1(signal: PriceBar, m15: PriceBar[], signalSec: number): PriceBar[] {
  const start = signal.time;
  const end = start + signalSec;
  return m15.filter((bar) => bar.time >= start && bar.time < end);
}

function stopFromM15(side: 'BUY' | 'SELL', m15Bar: PriceBar, buffer: number, symbol: string): number {
  if (side === 'BUY') return roundPx(symbol, m15Bar.low - buffer);
  return roundPx(symbol, m15Bar.high + buffer);
}

function tp1Anchor(side: 'BUY' | 'SELL', entry: number, signal: PriceBar): number {
  const mid = candleMid(signal);
  if (side === 'BUY') {
    if (mid > entry) return mid;
    const raw = Math.max(signal.close, mid);
    if (raw > entry + 0.01) return raw;
    return Math.max(signal.high, entry + 0.5);
  }
  if (mid < entry) return mid;
  const raw = Math.min(signal.close, signal.low);
  if (raw < entry - 0.01) return raw;
  return Math.min(signal.low, entry - 0.5);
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

function latestM15AtOrBefore(time: number, m15: PriceBar[]): PriceBar | undefined {
  let pick: PriceBar | undefined;
  for (const bar of m15) {
    if (bar.time <= time) pick = bar;
    else break;
  }
  return pick;
}

export function assembleGoldScalpH1Setup(
  symbol: string,
  side: 'BUY' | 'SELL',
  signal: PriceBar,
  entryBar: PriceBar,
  m15: PriceBar[],
  params: StrategyParams | Record<string, number>,
  reason: string,
  frames: ScalpFrames = H1_FRAMES,
): GoldScalpSetup | null {
  const { slBufferPoints, maxStopLossPoints } = resolveGoldScalpParams(params);
  const m15Inside = m15BarsInsideH1(signal, m15, frames.signalSec);
  const slBar =
    m15Inside.at(-1)
    ?? latestM15AtOrBefore(signal.time + frames.signalSec - frames.stopSec, m15);
  if (!slBar) return null;

  const entry = roundPx(symbol, entryBar.open);
  const structuralSl = stopFromM15(side, slBar, slBufferPoints, symbol);
  const { stopLoss, capped } = clampStructuralStopLoss(side, entry, structuralSl, maxStopLossPoints, symbol);
  const mid = roundPx(symbol, candleMid(signal));
  const { tp1, tp2, tp3 } = targetsFromMid(symbol, side, entry, signal);

  if (side === 'BUY' && (stopLoss >= entry || tp1 <= entry)) return null;
  if (side === 'SELL' && (stopLoss <= entry || tp1 >= entry)) return null;

  const slNote = capped
    ? `SL capped at ${maxStopLossPoints} pt (M15 level was wider)`
    : `SL = M15 wick ± ${slBufferPoints} pt`;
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
    reason: `${reason} · entry next H1 open · TP = signal 50% (${mid}) · ${slNote}`,
  };
}

/** Scan on H1 + M15; entry = next H1 open (mirror of H4 Gold Scalping). */
export function scanGoldScalpingH1Setups(
  h1: PriceBar[],
  m15: PriceBar[],
  params: StrategyParams | Record<string, number>,
  symbol: string,
  frames: ScalpFrames = H1_FRAMES,
): GoldScalpSetup[] {
  const setups: GoldScalpSetup[] = [];
  const cfg = resolveGoldScalpParams(params);
  const minH1 = cfg.requireConsecutiveH4 ? 3 : 2;
  if (h1.length < minH1 || m15.length < 8) return setups;

  for (let i = 0; i < h1.length - 1; i += 1) {
    const signal = h1[i];
    const entryBar = h1[i + 1];
    const prior = cfg.requireConsecutiveH4 ? h1[i - 1] : undefined;
    if (cfg.requireConsecutiveH4 && (i < 1 || !prior)) continue;

    let side: 'BUY' | 'SELL' | null = null;
    if (isRed(signal) && (!cfg.requireConsecutiveH4 || isRed(prior!))) side = 'SELL';
    else if (isGreen(signal) && (!cfg.requireConsecutiveH4 || isGreen(prior!))) side = 'BUY';
    else continue;

    const color = side === 'SELL' ? 'red H1' : 'green H1';
    const consecutive = cfg.requireConsecutiveH4 ? '2× ' : '';
    const setup = assembleGoldScalpH1Setup(
      symbol,
      side,
      signal,
      entryBar,
      m15,
      params,
      `${consecutive}${color} close`,
      frames,
    );
    if (setup) setups.push(setup);
  }
  return setups;
}

export async function loadGoldScalpH1BarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
): Promise<GoldScalpH1BarSet> {
  const [h1, m15] = await Promise.all([load(GOLD_SCALP_H1_TF, 600), load(GOLD_SCALP_M15_TF, 2400)]);
  return { h1, m15 };
}

export function evaluateGoldScalpingH1Live(input: {
  symbol: string;
  params: StrategyParams;
  goldScalpH1Bars: GoldScalpH1BarSet;
  ask: number;
  bid: number;
  strategyId?: string;
}): LiveSignalEvaluation {
  return evaluateGoldScalpLive({
    label: 'Gold Scalping (H1)',
    frame: 'H1',
    keyPrefix: input.strategyId?.trim() || 'GOLD_SCALP_H1',
    signalBars: input.goldScalpH1Bars.h1,
    stopBars: input.goldScalpH1Bars.m15,
    signalSec: SMC_PERIOD_SEC.H1,
    stopSec: SMC_PERIOD_SEC.M15,
    bid: input.bid,
    scan: (h1, m15) => scanGoldScalpingH1Setups(h1, m15, input.params, input.symbol),
    noSetup: 'Latest H1 close is not a clear red (sell) or green (buy) candle.',
  });
}
