import { priceDigits } from './chart-trade-levels.util';
import { capStopLossPointsDistance, GLOBAL_MAX_STOP_LOSS_POINTS } from './stop-loss-cap.util';
import { completedBars } from './smc/smc-detect';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import { isFxSpotSessionOpen, tradeOnSelectedDays } from './strategy-ist-calendar.util';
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

export function isGoldScalpEntryH1Active(entryTime: number, nowSec = Math.floor(Date.now() / 1000)): boolean {
  return nowSec >= entryTime && nowSec < entryTime + SMC_PERIOD_SEC.H1;
}

function formingH1Bar(rawH1: PriceBar[], nowSec: number): PriceBar | undefined {
  return rawH1.find((bar) => bar.time <= nowSec && nowSec < bar.time + SMC_PERIOD_SEC.H1);
}

/** Live: trade the open H1 candle using tick mid (red → sell, green → buy) at market. */
function evaluateFormingGoldScalpH1(input: {
  symbol: string;
  params: StrategyParams;
  goldScalpH1Bars: GoldScalpH1BarSet;
  ask: number;
  bid: number;
  alertPrefix: string;
  now: number;
  m15Bars: PriceBar[];
}): LiveSignalEvaluation | null {
  const forming = formingH1Bar(input.goldScalpH1Bars.h1, input.now);
  if (!forming) return null;
  if (!tradeOnSelectedDays(forming.time, 'ALL')) return null;

  const mid = (input.bid + input.ask) / 2;
  const flatTol = 0.01;
  let side: 'BUY' | 'SELL' | null = null;
  if (mid > forming.open + flatTol) side = 'BUY';
  else if (mid < forming.open - flatTol) side = 'SELL';
  if (!side) {
    return {
      signal: 'HOLD',
      note: 'Forming H1 is flat (price ≈ open) — wait for clear red or green intrabar move.',
    };
  }

  const livePx = side === 'BUY' ? input.ask : input.bid;
  const signalLive: PriceBar = {
    time: forming.time,
    open: forming.open,
    high: Math.max(forming.high, input.ask, input.bid, livePx),
    low: Math.min(forming.low, input.ask, input.bid, livePx),
    close: livePx,
  };
  const entryBarLive: PriceBar = {
    time: forming.time,
    open: livePx,
    high: signalLive.high,
    low: signalLive.low,
    close: livePx,
  };
  const m15InHour = input.m15Bars.filter(
    (bar) => bar.time >= forming.time && bar.time < forming.time + SMC_PERIOD_SEC.H1,
  );
  const color = side === 'SELL' ? 'red (forming)' : 'green (forming)';
  const setup = assembleGoldScalpH1Setup(
    input.symbol,
    side,
    signalLive,
    entryBarLive,
    m15InHour.length >= 1 ? m15InHour : input.m15Bars,
    input.params,
    `${color} H1 · entry live intrabar`,
  );
  if (!setup) {
    return {
      signal: 'HOLD',
      note: `Forming H1 ${side} setup invalid (SL/TP vs live entry) — retrying while this H1 is open.`,
    };
  }
  return {
    signal: setup.side,
    alertKey: `${input.alertPrefix}:forming:${forming.time}`,
    setupEntryTime: forming.time,
    note: setup.reason.replace('entry next H1 open', 'entry at market (forming H1)'),
    entryPrice: livePx,
    stopLoss: setup.stopLoss,
    takeProfit: setup.takeProfit1,
    takeProfit1: setup.takeProfit1,
    takeProfit2: setup.takeProfit2,
    takeProfit3: setup.takeProfit3,
  };
}

function h1BarsForLiveScan(rawH1: PriceBar[], h1Closed: PriceBar[], entryTime: number): PriceBar[] {
  if (h1Closed.some((bar) => bar.time === entryTime)) return h1Closed;
  const forming = rawH1.find((bar) => bar.time === entryTime);
  if (forming) return [...h1Closed, forming];
  return h1Closed;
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
  const alertPrefix = input.strategyId?.trim() || 'GOLD_SCALP_H1';
  const now = Math.floor(Date.now() / 1000);
  if (!isFxSpotSessionOpen(now)) {
    return { signal: 'HOLD', note: 'Weekend market break — no Gold Scalp H1 live signal (Sat–Sun IST).' };
  }
  const h1Closed = completedBars(input.goldScalpH1Bars.h1, SMC_PERIOD_SEC.H1, now);
  const m15All = input.goldScalpH1Bars.m15;
  const m15 = completedBars(m15All, SMC_PERIOD_SEC.M15, now);
  if (m15All.length < 4) {
    return { signal: 'HOLD', note: 'Gold Scalping (H1) is waiting for M15 history.' };
  }

  const inFormingHour = Boolean(formingH1Bar(input.goldScalpH1Bars.h1, now));
  const formingLive = evaluateFormingGoldScalpH1({
    symbol: input.symbol,
    params: input.params,
    goldScalpH1Bars: input.goldScalpH1Bars,
    ask: input.ask,
    bid: input.bid,
    alertPrefix,
    now,
    m15Bars: m15All,
  });
  if (inFormingHour) {
    return formingLive ?? { signal: 'HOLD', note: 'Gold Scalping (H1) — no forming H1 bar in history.' };
  }
  if (formingLive && (formingLive.signal === 'BUY' || formingLive.signal === 'SELL')) {
    return formingLive;
  }

  if (h1Closed.length < 1) {
    return { signal: 'HOLD', note: 'Gold Scalping (H1) is waiting for a closed H1 signal candle.' };
  }
  const signalBar = h1Closed.at(-1)!;
  const entryTime = signalBar.time + SMC_PERIOD_SEC.H1;
  if (!tradeOnSelectedDays(entryTime, 'ALL')) {
    return { signal: 'HOLD', note: 'Entry H1 falls on weekend (backtest excludes Sat–Sun IST).' };
  }
  if (now < entryTime) {
    return { signal: 'HOLD', note: 'Signal H1 closed — waiting for next H1 open (backtest entry time).' };
  }
  if (!isGoldScalpEntryH1Active(entryTime, now)) {
    return {
      signal: 'HOLD',
      note: 'Entry H1 ended — same setup as backtest; wait for the next closed H1 (red → sell, green → buy).',
    };
  }
  const h1ForScan = h1BarsForLiveScan(input.goldScalpH1Bars.h1, h1Closed, entryTime);
  const setups = scanGoldScalpingH1Setups(h1ForScan, m15, input.params, input.symbol);
  const fresh = setups.find((row) => row.signalTime === signalBar.time && row.entryTime === entryTime);
  if (!fresh) {
    return { signal: 'HOLD', note: 'Latest H1 close is not a clear red (sell) or green (buy) candle.' };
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