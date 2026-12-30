/**
 * FVG_IFVG — "FVG + IFVG" (XAUUSD). Entries: see fvg-entries.ts.
 * SL: the strategy's own (beyond the zone, or beyond the three breakaway candles), at most 10 points from the entry.
 * TP1 / TP2 / TP3 = 1:1 / 1:2 / 1:3 of that SL. The whole trade closes at TP2; TP1 and TP3 are only shown. With SL trail
 * (sl-trail.ts) half closes at TP1 and the SL of the rest moves to the entry. One trade at a time. Backtest, chart, forward test, alerts and auto trade all use this scan.
 */
import { nowOnBarClock } from '../bar-time.util';
import { priceDigits } from '../chart-trade-levels.util';
import { closedIchimokuBars as closedBars } from '../ichimoku-cloud.live';
import { inferBarPeriodSeconds } from '../strategy-bar-timeframe.util';
import { slTrailOn, slTrailReached, slTrailStep, slTrailStepBar } from '../sl-trail';
import type { LiveSignalEvaluation, PriceBar, StrategyParams } from '../strategy.types';
import { findFvgSignals, FvgEntryKind, FvgSignal, FvgZone } from './fvg-entries';

export const FVG_IFVG_ID = 'FVG_IFVG';
/** The user's limit: the SL is never further than this from the entry, whatever is typed. */
export const FVG_MAX_STOP_POINTS = 10;
export const FVG_LIVE_BARS = 600;

export type FvgExitTarget = 1 | 2 | 3;

export function resolveFvgSettings(params: StrategyParams | Record<string, number | undefined>) {
  const read = (key: string, fallback: number, least: number) => {
    const value = (params as Record<string, unknown>)[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= least ? value : fallback;
  };
  const on = (key: string, fallback: 0 | 1) => read(key, fallback, 0) >= 1;
  return {
    /** The entries that are switched on. Breakaway is off unless chosen: it lost in the tests. */
    kinds: new Set<FvgEntryKind>([
      ...(on('enablePullback', 1) ? ['PULLBACK' as const] : []),
      ...(on('enableBreakaway', 0) ? ['BREAKAWAY' as const] : []),
      ...(on('enableIfvg', 1) ? ['IFVG' as const] : []),
    ]),
    maxStopPoints: Math.min(FVG_MAX_STOP_POINTS, read('stopLossPoints', FVG_MAX_STOP_POINTS, 0.1)),
    minFvgPoints: read('minFvgPoints', 1, 0.01),
    slBufferPoints: read('slBufferPoints', 0.5, 0),
    expiryCandles: Math.floor(read('pendingExpiryCandles', 30, 1)),
    exitTarget: Math.min(3, Math.floor(read('exitTarget', 2, 1))) as FvgExitTarget,
    slTrail: slTrailOn(params),
  };
}

export interface FvgLevels {
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
}

export interface FvgTrade extends FvgLevels {
  kind: FvgEntryKind;
  side: 'BUY' | 'SELL';
  /** Candle of the entry: a market entry is at its close, a breakaway inside it. */
  time: number;
  zone: FvgZone;
  exit: 'STOP_LOSS' | 'BREAKEVEN' | 'TARGET' | 'OPEN';
  exitPrice: number;
  exitTime: number;
  /** TP1–TP3 reached before the exit. */
  targetsHit: [boolean, boolean, boolean];
  points: number;
  /** SL trail: points of the half closed at the step and of the rest. */
  parts?: { step: number; rest: number };
  maxFavorablePrice: number;
  maxFavorablePoints: number;
  reason: string;
}

/** A breakaway still waiting for its break after the last closed candle. */
export interface FvgPending extends FvgLevels {
  signal: FvgSignal;
  expiresAt: number;
}

const KIND_TEXT: Record<FvgEntryKind, string> = {
  PULLBACK: 'FVG pullback', BREAKAWAY: 'FVG breakaway', IFVG: 'IFVG retest',
};

/** The strategy's own stop when it is at most `maxStop` away, else `maxStop`; the targets follow from it. */
export function fvgLevels(symbol: string, side: 'BUY' | 'SELL', entry: number, ownRisk: number, maxStop: number): FvgLevels {
  const factor = 10 ** priceDigits(symbol);
  const px = (value: number) => Math.round(value * factor) / factor;
  const dir = side === 'BUY' ? 1 : -1;
  const risk = Math.min(ownRisk, maxStop);
  return {
    entry: px(entry), stopLoss: px(entry - dir * risk), tp1: px(entry + dir * risk), tp2: px(entry + dir * risk * 2), tp3: px(entry + dir * risk * 3),
  };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function reasonOf(signal: FvgSignal, levels: FvgLevels): string {
  const zone = `${round2(signal.zone.lower)}–${round2(signal.zone.upper)}`;
  return `${signal.side}: ${KIND_TEXT[signal.kind]}, zone ${zone}. Entry ${levels.entry} · SL ${levels.stopLoss} · TP1 ${levels.tp1} · TP2 ${levels.tp2} (exit) · TP3 ${levels.tp3}.`;
}

/** Scans closed candles, oldest first. A setup is taken only when no trade is open or waiting. */
export function scanFvg(
  bars: PriceBar[], params: StrategyParams | Record<string, number | undefined>, symbol = 'XAUUSD',
): { trades: FvgTrade[]; pending?: FvgPending } {
  const periodSec = inferBarPeriodSeconds(bars);
  if (!periodSec) return { trades: [] };
  const settings = resolveFvgSettings(params);
  const signals = findFvgSignals(bars, {
    periodSec, minWidth: settings.minFvgPoints, stopBuffer: settings.slBufferPoints, expiryCandles: settings.expiryCandles,
  }).filter((signal) => settings.kinds.has(signal.kind));
  const trades: FvgTrade[] = [];
  let freeFrom = 0;
  for (const signal of signals) {
    if (signal.index < freeFrom) continue;
    const buy = signal.side === 'BUY';
    const ownRisk = Math.abs(signal.entry - signal.stopLoss);
    if (!(ownRisk > 0)) continue;
    let levels = fvgLevels(symbol, signal.side, signal.entry, ownRisk, settings.maxStopPoints);
    let entered = signal.index;
    if (signal.entryType === 'STOP') {
      const until = signal.index + settings.expiryCandles;
      let i = signal.index + 1;
      let filled = false;
      for (; i < bars.length && i <= until; i += 1) {
        const bar = bars[i];
        // Opened past TP1, halfway to the exit: too late to enter.
        if (buy ? bar.open >= levels.tp1 : bar.open <= levels.tp1) break;
        if (buy ? bar.high >= levels.entry : bar.low <= levels.entry) {
          filled = true;
          break;
        }
        if (buy ? bar.low <= levels.stopLoss : bar.high >= levels.stopLoss) break;
      }
      if (!filled) {
        if (i >= bars.length && i <= until) {
          return { trades, pending: { ...levels, signal, expiresAt: bars[signal.index].time + periodSec * (settings.expiryCandles + 1) } };
        }
        freeFrom = i;
        continue;
      }
      const price = buy ? Math.max(bars[i].open, levels.entry) : Math.min(bars[i].open, levels.entry);
      if (price !== levels.entry) levels = fvgLevels(symbol, signal.side, price, ownRisk, settings.maxStopPoints);
      entered = i;
    }
    const start = signal.entryType === 'STOP' ? entered : entered + 1;
    const { exitIndex, ...outcome } = follow(bars, start, buy, levels, settings.exitTarget, settings.slTrail ? symbol : undefined);
    trades.push({
      kind: signal.kind, side: signal.side, time: bars[entered].time, zone: signal.zone, ...levels, ...outcome, reason: reasonOf(signal, levels),
    });
    freeFrom = exitIndex;
  }
  return { trades };
}

/** A candle that touches both the stop and a target counts as the stop (the safer reading). `slTrail`: the symbol, when SL trail is on. */
function follow(bars: PriceBar[], start: number, buy: boolean, levels: FvgLevels, exitTarget: FvgExitTarget, slTrail?: string) {
  const gain = (price: number) => (buy ? price - levels.entry : levels.entry - price);
  const targets = [levels.tp1, levels.tp2, levels.tp3];
  const targetsHit: [boolean, boolean, boolean] = [false, false, false];
  const side = buy ? 'BUY' : 'SELL';
  const final = targets[exitTarget - 1];
  const step = slTrail === undefined ? undefined : slTrailStep(slTrail, levels.entry, levels.tp1, final);
  let stepped = false;
  let best = levels.entry;
  const end = (exit: FvgTrade['exit'], exitPrice: number, exitTime: number, exitIndex: number) => ({
    exit, exitPrice, exitTime, exitIndex, targetsHit,
    points: round2(stepped ? (gain(step!) + gain(exitPrice)) / 2 : gain(exitPrice)),
    ...(stepped ? { parts: { step: round2(gain(step!)), rest: round2(gain(exitPrice)) } } : {}),
    maxFavorablePrice: best, maxFavorablePoints: round2(gain(best)),
  });
  for (let i = start; i < bars.length; i += 1) {
    const bar = bars[i];
    const stop = stepped ? levels.entry : levels.stopLoss;
    if (buy ? bar.low <= stop : bar.high >= stop) return end(stepped ? 'BREAKEVEN' : 'STOP_LOSS', stop, bar.time, i);
    const top = buy ? bar.high : bar.low;
    if (gain(top) > gain(best)) best = top;
    targets.forEach((target, n) => {
      if (n < exitTarget && gain(best) >= gain(target)) targetsHit[n] = true;
    });
    const steps = step !== undefined && !stepped && slTrailReached(side, top, step);
    if (steps) stepped = true;
    if (targetsHit[exitTarget - 1]) return end('TARGET', final, bar.time, i);
    if (steps && slTrailStepBar(side, bar, levels.entry) === 'ENTRY') return end('BREAKEVEN', levels.entry, bar.time, i);
  }
  const last = bars[bars.length - 1];
  return end('OPEN', last.close, last.time, bars.length);
}

export const closedFvgBars = closedBars;

const keyOf = (signal: FvgSignal) => `${FVG_IFVG_ID}:${signal.time}:${signal.kind}:${signal.side}`;

/**
 * BUY or SELL at the close of the setup candle, or for a breakaway once the price breaks its level. A breakaway that
 * still waits comes back as `pending`. Not entered when the price is already past TP1 or when the running candle has
 * already reached the stop or the exit.
 */
export function evaluateFvgLive(input: {
  symbol: string; params: StrategyParams; bars: PriceBar[]; bid?: number; nowSec?: number;
}): LiveSignalEvaluation {
  const closed = closedFvgBars(input.bars, input.nowSec);
  const last = closed.at(-1);
  if (!last || closed.length < 24) return { signal: 'HOLD', note: 'FVG + IFVG is waiting for candles.' };
  const { trades, pending } = scanFvg(closed, input.params, input.symbol);
  const running = [...input.bars].sort((a, b) => a.time - b.time).find((bar) => bar.time > last.time);
  const price = input.bid ?? running?.close ?? last.close;
  const trade = trades.at(-1);
  const fresh = trade && trade.kind !== 'BREAKAWAY' && trade.time === last.time ? trade : undefined;
  const found = pending ?? fresh;
  if (!found) return { signal: 'HOLD', note: `No FVG setup on the latest closed candle.${trade ? ` Last: ${trade.reason}` : ''}` };

  const side = pending ? pending.signal.side : fresh!.side;
  const key = pending ? keyOf(pending.signal) : `${FVG_IFVG_ID}:${fresh!.time}:${fresh!.kind}:${side}`;
  const note = pending ? reasonOf(pending.signal, pending) : fresh!.reason;
  const buy = side === 'BUY';
  const levels = {
    entryPrice: found.entry, stopLoss: found.stopLoss, takeProfit: found.tp2, takeProfit1: found.tp1, takeProfit2: found.tp2,
    // The broker's target is TP3 of the plan, so it is TP2 here: the whole trade closes there.
    takeProfit3: found.tp2,
  };
  const over = running && (buy
    ? running.low <= found.stopLoss || running.high >= found.tp2 : running.high >= found.stopLoss || running.low <= found.tp2);
  if (over || (buy ? price >= found.tp1 || price <= found.stopLoss : price <= found.tp1 || price >= found.stopLoss)) {
    return { signal: 'HOLD', note: `Too late to enter. ${note}` };
  }
  if (pending && (buy ? price < pending.entry : price > pending.entry)) {
    return {
      signal: 'HOLD',
      note: `Waiting for the break. ${note}`,
      pending: { side, key, expiresAt: pending.expiresAt, entry: pending.entry, stopLoss: pending.stopLoss, takeProfit1: pending.tp1, takeProfit2: pending.tp2 },
      messageTarget3: pending.tp3,
    };
  }
  // The backtest enters at the close of the setup candle; a breakaway enters whenever its level breaks.
  const signalSec = inferBarPeriodSeconds(closed) ?? 900;
  const age = pending ? {} : { setupAgeSec: Math.max(0, nowOnBarClock(input.bars, input.nowSec ?? Math.floor(Date.now() / 1000)) - last.time - signalSec), signalSec };
  return { signal: side, alertKey: key, note, ...levels, ...age, messageTarget3: found.tp3 };
}
