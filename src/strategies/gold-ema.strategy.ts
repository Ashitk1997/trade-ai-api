/**
 * GOLD_EMA_40_75 — gold, M15. Only closed candles are read.
 * BUY at the close of the candle on which EMA 40 crosses above EMA 75; SELL when it crosses below.
 * Exit (the target): the close of the candle on which the averages cross back. That candle opens the opposite trade.
 * With SL trail (sl-trail.ts) half closes at 1R and the SL of the rest moves to the entry.
 * SL: an emergency stop at a fixed distance from the entry (50 points by default); after it the next cross is awaited.
 * Backtest, chart, forward test and auto trade all use this file.
 */
import { closedIchimokuBars as closedBars, roundIchimokuPrice as roundPrice } from './ichimoku-cloud.live';
import { slTrailOn, slTrailReached, slTrailRiskStep, slTrailStepBar } from './sl-trail';
import type { LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

export const GOLD_EMA_ID = 'GOLD_EMA_40_75';
export const GOLD_EMA_FAST = 40;
export const GOLD_EMA_SLOW = 75;
export const GOLD_EMA_STOP_POINTS = 50;
/** Live it runs on this timeframe only; a backtest may use any. */
export const GOLD_EMA_TIMEFRAME = 15;
/** Candles loaded for a live check: enough for EMA 75 to be the same as with the whole history. */
export const GOLD_EMA_LIVE_BARS = 800;
/** No trades while the averages still depend on where the history starts. */
const WARMUP = GOLD_EMA_SLOW * 3;

type Side = 'BUY' | 'SELL';

export interface GoldEmaLines {
  fast: number[];
  slow: number[];
}

/** SL distance in price points, 5 to 500; anything else is the default. */
export function goldEmaStopPoints(params: StrategyParams | Record<string, number | undefined> = {}): number {
  const value = params.emergencyStopPoints;
  return typeof value === 'number' && value >= 5 && value <= 500 ? value : GOLD_EMA_STOP_POINTS;
}

/** Why the typed SL cannot be used; a wrong value is refused, not silently replaced. */
export function goldEmaStopProblem(strategyId: string, params: StrategyParams | Record<string, number | undefined>): string | undefined {
  const value = params.emergencyStopPoints;
  return strategyId === GOLD_EMA_ID && value !== undefined && goldEmaStopPoints(params) !== value ? 'SL must be 5 to 500 points.' : undefined;
}

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  values.forEach((value, i) => out.push(i ? value * k + out[i - 1] * (1 - k) : value));
  return out;
}

export function goldEmaLines(bars: PriceBar[]): GoldEmaLines {
  const closes = bars.map((bar) => bar.close);
  return { fast: ema(closes, GOLD_EMA_FAST), slow: ema(closes, GOLD_EMA_SLOW) };
}

/** Which side candle `i` is on. Equal averages keep the side before them. */
function sideAt(lines: GoldEmaLines, i: number): Side | null {
  for (let j = i; j >= WARMUP - 1; j -= 1) {
    const gap = lines.fast[j] - lines.slow[j];
    if (gap !== 0) return gap > 0 ? 'BUY' : 'SELL';
  }
  return null;
}

/** The setup candle `i` completes: the averages crossed on it. */
export function goldEmaEntry(bars: PriceBar[], lines: GoldEmaLines, i: number, stopPoints: number): { side: Side; stopLoss: number } | null {
  if (i < WARMUP) return null;
  const side = sideAt(lines, i);
  const before = sideAt(lines, i - 1);
  if (!side || !before || side === before) return null;
  return { side, stopLoss: bars[i].close + (side === 'BUY' ? -stopPoints : stopPoints) };
}

/** Whether the close of candle `i` ends a trade: the averages are crossed against it. */
export function goldEmaExit(lines: GoldEmaLines, i: number, side: Side): boolean {
  const now = sideAt(lines, i);
  return now !== null && now !== side;
}

export interface GoldEmaTrade {
  side: Side;
  /** Open time of the signal candle; the entry is at its close. */
  time: number;
  entry: number;
  stopLoss: number;
  /** Missing while the trade is running. */
  exitReason?: 'CROSS' | 'STOP_LOSS' | 'BREAK_EVEN';
  open: boolean;
  /** A running trade is valued at the last close. */
  exitPrice: number;
  exitTime: number;
  /** Points before costs. */
  points: number;
  /** SL trail: points of the half closed at 1R and of the rest (`points` counts them half and half). */
  parts?: { step: number; rest: number };
  maxFavorablePrice: number;
  maxFavorablePoints: number;
}

export function goldEmaNote(lines: GoldEmaLines, i: number): string {
  const now = i < WARMUP ? null : sideAt(lines, i);
  return now
    ? `EMA ${GOLD_EMA_FAST} is ${now === 'BUY' ? 'above' : 'below'} EMA ${GOLD_EMA_SLOW}: waiting for the next cross.`
    : `Not enough candles for EMA ${GOLD_EMA_SLOW} yet.`;
}

/** Scans closed candles, oldest first. One trade at a time; the candle that ends one starts the next. */
export function scanGoldEma(bars: PriceBar[], params: StrategyParams = {}): { trades: GoldEmaTrade[]; lines: GoldEmaLines; note: string } {
  const lines = goldEmaLines(bars);
  const stopPoints = goldEmaStopPoints(params);
  const trades: GoldEmaTrade[] = [];
  const slTrail = slTrailOn(params);
  let open: GoldEmaTrade | undefined;
  let stepped = false;
  bars.forEach((bar, i) => {
    if (open) {
      const trade = open;
      const dir = trade.side === 'BUY' ? 1 : -1;
      const adverse = dir > 0 ? bar.low : bar.high;
      const favorable = dir > 0 ? bar.high : bar.low;
      trade.exitTime = bar.time;
      trade.exitPrice = bar.close;
      const stop = stepped ? trade.entry : trade.stopLoss;
      const step = slTrailRiskStep(trade.entry, trade.stopLoss);
      if ((adverse - stop) * dir <= 0) {
        trade.exitReason = stepped ? 'BREAK_EVEN' : 'STOP_LOSS';
        // A candle that opens beyond the stop fills at its open, not at the stop.
        trade.exitPrice = (bar.open - stop) * dir < 0 ? bar.open : stop;
      } else {
        if ((favorable - trade.maxFavorablePrice) * dir > 0) trade.maxFavorablePrice = favorable;
        if (goldEmaExit(lines, i, trade.side)) trade.exitReason = 'CROSS';
        if (slTrail && !stepped && slTrailReached(trade.side, favorable, step)) {
          stepped = true;
          if (slTrailStepBar(trade.side, bar, trade.entry) === 'ENTRY') Object.assign(trade, { exitReason: 'BREAK_EVEN', exitPrice: trade.entry });
        }
      }
      trade.open = !trade.exitReason;
      const rest = (trade.exitPrice - trade.entry) * dir;
      if (stepped) trade.parts = { step: (step - trade.entry) * dir, rest };
      trade.points = trade.parts ? (trade.parts.step + rest) / 2 : rest;
      trade.maxFavorablePoints = (trade.maxFavorablePrice - trade.entry) * dir;
      if (trade.open) return;
      open = undefined;
    }
    const setup = goldEmaEntry(bars, lines, i, stopPoints);
    if (!setup) return;
    open = {
      ...setup, time: bar.time, entry: bar.close, open: true, exitPrice: bar.close, exitTime: bar.time,
      points: 0, maxFavorablePrice: bar.close, maxFavorablePoints: 0,
    };
    stepped = false;
    trades.push(open);
  });
  const note = open
    ? `${open.side}: EMA ${GOLD_EMA_FAST} crossed ${open.side === 'BUY' ? 'above' : 'below'} EMA ${GOLD_EMA_SLOW}. Emergency SL ${stopPoints} points; exit when they cross back.`
    : goldEmaNote(lines, bars.length - 1);
  return { trades, lines, note };
}

/** BUY or SELL only when the newest closed candle is the entry candle: the same scan as the backtest. */
export function evaluateGoldEmaLive(input: { symbol: string; params: StrategyParams; bars: PriceBar[]; nowSec?: number }): LiveSignalEvaluation {
  const closed = closedBars(input.bars, input.nowSec);
  const last = closed.at(-1);
  if (!last) return { signal: 'HOLD', note: 'Gold 40/75 EMA is waiting for candles.' };
  const { trades, note } = scanGoldEma(closed, input.params);
  const trade = trades.at(-1);
  if (!trade || trade.time !== last.time) return { signal: 'HOLD', note };
  return {
    signal: trade.side,
    alertKey: `${GOLD_EMA_ID}:${trade.time}:${trade.side}`,
    note,
    setupEntryTime: trade.time,
    entryPrice: roundPrice(input.symbol, trade.entry),
    stopLoss: roundPrice(input.symbol, trade.stopLoss),
  };
}
