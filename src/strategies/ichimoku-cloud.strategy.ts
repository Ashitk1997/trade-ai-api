/**
 * ICHIMOKU_CLOUD — any symbol, any timeframe. Only closed candles are read and only prices, so it works for every market.
 * Lines as TradingView draws them (9 / 26 / 52 / 26). The trades come from the leading cloud, the part drawn 25 candles
 * ahead of the price:
 * BUY at the close of the candle on which leading span A crosses above leading span B; SELL when it crosses below.
 * SL: the low of the candle before the entry candle for a BUY, its high for a SELL; it does not move.
 * With SL trail (sl-trail.ts) half closes at 1R and the SL of the rest moves to the entry.
 * Exit (the target): the close of the candle on which the spans cross back. That candle opens the opposite trade.
 */
import { slTrailOn, slTrailReached, slTrailRiskStep, slTrailStepBar } from './sl-trail';
import type { PriceBar, StrategyParams } from './strategy.types';

export const ICHIMOKU_ID = 'ICHIMOKU_CLOUD';

const ATR_PERIOD = 14;

export interface IchimokuSettings {
  conversionPeriod: number;
  basePeriod: number;
  spanBPeriod: number;
  displacement: number;
  /** No trade when the SL is further than this many price points (0 = no limit). */
  maxStopPoints: number;
  /** Take only these setups; params: 0 = both, 1 = BUY, 2 = SELL. */
  onlySide?: 'BUY' | 'SELL';
  /** Most entries in one day of the candles' clock (0 = no limit). */
  maxTradesPerDay: number;
  slTrail: boolean;
}

export function resolveIchimokuSettings(params: StrategyParams = {}): IchimokuSettings {
  const read = (value: number | undefined, fallback: number, min: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, value) : fallback;
  const period = (value: number | undefined, fallback: number) => Math.round(read(value, fallback, 1));
  return {
    conversionPeriod: period(params.conversionPeriod, 9),
    basePeriod: period(params.basePeriod, 26),
    spanBPeriod: period(params.spanBPeriod, 52),
    displacement: period(params.displacement, 26),
    maxStopPoints: read(params.maxStopPoints, 0, 0),
    ...(params.tradeSide === 1 ? { onlySide: 'BUY' as const } : params.tradeSide === 2 ? { onlySide: 'SELL' as const } : {}),
    maxTradesPerDay: Math.floor(read(params.maxTradesPerDay, 0, 0)),
    slTrail: slTrailOn(params),
  };
}

/** One value per candle; NaN until there is enough history. */
export interface IchimokuLines {
  conversion: number[];
  base: number[];
  /** Cloud edges at the candle they are drawn on. */
  cloudA: number[];
  cloudB: number[];
  /** Cloud edges calculated on the candle; drawn `shift` candles later. */
  aheadA: number[];
  aheadB: number[];
  atr: number[];
  /** Candles the cloud is moved ahead (and the lagging line back). */
  shift: number;
}

function midpoints(bars: PriceBar[], period: number): number[] {
  return bars.map((_, i) => {
    if (i < period - 1) return Number.NaN;
    let high = -Infinity;
    let low = Infinity;
    for (let j = i - period + 1; j <= i; j += 1) {
      if (bars[j].high > high) high = bars[j].high;
      if (bars[j].low < low) low = bars[j].low;
    }
    return (high + low) / 2;
  });
}

function atrSeries(bars: PriceBar[]): number[] {
  const out: number[] = [];
  let sum = 0;
  bars.forEach((bar, i) => {
    const prev = bars[i - 1]?.close ?? bar.open;
    const range = Math.max(bar.high, prev) - Math.min(bar.low, prev);
    if (i < ATR_PERIOD) {
      sum += range;
      out.push(i === ATR_PERIOD - 1 ? sum / ATR_PERIOD : Number.NaN);
    } else {
      out.push((out[i - 1] * (ATR_PERIOD - 1) + range) / ATR_PERIOD);
    }
  });
  return out;
}

export function ichimokuLines(bars: PriceBar[], settings: IchimokuSettings): IchimokuLines {
  const conversion = midpoints(bars, settings.conversionPeriod);
  const base = midpoints(bars, settings.basePeriod);
  const aheadB = midpoints(bars, settings.spanBPeriod);
  const aheadA = conversion.map((value, i) => (value + base[i]) / 2);
  const shift = settings.displacement - 1;
  const drawn = (line: number[]) => line.map((_, i) => (i >= shift ? line[i - shift] : Number.NaN));
  return { conversion, base, aheadA, aheadB, cloudA: drawn(aheadA), cloudB: drawn(aheadB), atr: atrSeries(bars), shift };
}

type Side = 'BUY' | 'SELL';

/** Which side the leading cloud of candle `i` is on: span A above span B is BUY. Equal spans keep the side before them. */
function cloudSide(lines: IchimokuLines, i: number): Side | null {
  for (let j = i; j >= 0; j -= 1) {
    const gap = lines.aheadA[j] - lines.aheadB[j];
    // Not enough history yet.
    if (Number.isNaN(gap)) return null;
    if (gap !== 0) return gap > 0 ? 'BUY' : 'SELL';
  }
  return null;
}

/** The base line must have moved at least this many ATR over the last 9 candles. */
const MIN_BASE_MOVE_ATR = 0.25;
const MIN_CLOUD_ATR = 0.5;
/** Most conversion/base crosses in the last 26 candles. */
const MAX_CROSSES = 2;

/** Why candle `i` counts as consolidation, or null when the market is trending. Information only: trades do not use it. */
export function consolidationReason(lines: IchimokuLines, i: number): string | null {
  const atr = lines.atr[i];
  if (!(atr > 0)) return 'no price movement';
  if (Math.abs(lines.cloudA[i] - lines.cloudB[i]) < MIN_CLOUD_ATR * atr) return 'thin cloud';
  const before = lines.base[i - 9];
  if (!(Math.abs(lines.base[i] - before) >= MIN_BASE_MOVE_ATR * atr)) return 'flat base line';
  let crosses = 0;
  let side = 0;
  for (let j = Math.max(0, i - 26); j <= i; j += 1) {
    const now = Math.sign(lines.conversion[j] - lines.base[j]);
    if (!now) continue;
    if (side && now !== side) crosses += 1;
    side = now;
  }
  return crosses > MAX_CROSSES ? 'lines keep crossing' : null;
}

export interface IchimokuEntry {
  side: Side;
  stopLoss: number;
  /** Why the setup is not traded; missing when it is. */
  skipped?: string;
}

/** The setup candle `i` completes: the leading spans crossed on it. */
export function ichimokuEntry(bars: PriceBar[], lines: IchimokuLines, i: number, settings: IchimokuSettings): IchimokuEntry | null {
  if (i < 1) return null;
  const side = cloudSide(lines, i);
  const before = cloudSide(lines, i - 1);
  if (!side || !before || side === before) return null;
  if (settings.onlySide && side !== settings.onlySide) return null;
  const stopLoss = side === 'BUY' ? bars[i - 1].low : bars[i - 1].high;
  const risk = (bars[i].close - stopLoss) * (side === 'BUY' ? 1 : -1);
  const skipped = risk <= 0 ? 'the candle closed beyond its own SL'
    : settings.maxStopPoints > 0 && risk > settings.maxStopPoints ? `SL is wider than ${settings.maxStopPoints} points` : undefined;
  return { side, stopLoss, ...(skipped ? { skipped } : {}) };
}

/** Whether the close of candle `i` ends a trade: the leading spans are crossed against it. */
export function ichimokuExit(lines: IchimokuLines, i: number, side: Side): boolean {
  const now = cloudSide(lines, i);
  return now !== null && now !== side;
}

/** CLOUD: the leading spans crossed back. BREAK_EVEN: the SL that SL trail moved to the entry. */
export type IchimokuExitReason = 'CLOUD' | 'STOP_LOSS' | 'BREAK_EVEN';

export interface IchimokuTrade {
  side: Side;
  /** Open time of the signal candle; the entry is at its close. */
  time: number;
  entry: number;
  stopLoss: number;
  /** Missing while the trade is running. */
  exitReason?: IchimokuExitReason;
  open: boolean;
  /** A running trade is valued at the last close. */
  exitPrice: number;
  exitTime: number;
  /** Points of the whole position, before costs. */
  points: number;
  /** SL trail: points of the half closed at 1R and of the rest (`points` counts them half and half). */
  parts?: { step: number; rest: number };
  maxFavorablePrice: number;
  maxFavorablePoints: number;
}

function followTrade(
  bars: PriceBar[], lines: IchimokuLines, start: number, side: Side, stopLoss: number, slTrail: boolean,
): IchimokuTrade & { exitIndex: number } {
  const dir = side === 'BUY' ? 1 : -1;
  const entry = bars[start].close;
  const step = slTrail ? slTrailRiskStep(entry, stopLoss) : undefined;
  let stepped = false;
  let best = entry;
  let i = start;
  let exitReason: IchimokuExitReason | undefined;
  let exitPrice = bars[bars.length - 1].close;
  while (!exitReason && i + 1 < bars.length) {
    i += 1;
    const bar = bars[i];
    const adverse = side === 'BUY' ? bar.low : bar.high;
    const stop = stepped ? entry : stopLoss;
    if ((adverse - stop) * dir <= 0) {
      exitReason = stepped ? 'BREAK_EVEN' : 'STOP_LOSS';
      // A candle that opens beyond the stop fills at its open, not at the stop.
      exitPrice = (bar.open - stop) * dir < 0 ? bar.open : stop;
      break;
    }
    const favorable = side === 'BUY' ? bar.high : bar.low;
    if ((favorable - best) * dir > 0) best = favorable;
    if (step !== undefined && !stepped && slTrailReached(side, favorable, step)) {
      stepped = true;
      if (slTrailStepBar(side, bar, entry) === 'ENTRY') {
        exitReason = 'BREAK_EVEN';
        exitPrice = entry;
        break;
      }
    }
    if (ichimokuExit(lines, i, side)) {
      exitReason = 'CLOUD';
      exitPrice = bar.close;
    }
  }
  const rest = (exitPrice - entry) * dir;
  const parts = stepped ? { step: (step! - entry) * dir, rest } : undefined;
  return {
    side, time: bars[start].time, entry, stopLoss, ...(exitReason ? { exitReason } : {}), open: !exitReason, exitPrice,
    exitTime: bars[i].time,
    points: parts ? (parts.step + rest) / 2 : rest,
    ...(parts ? { parts } : {}),
    maxFavorablePrice: best,
    maxFavorablePoints: (best - entry) * dir,
    exitIndex: exitReason ? i : bars.length,
  };
}

export interface IchimokuScan {
  trades: IchimokuTrade[];
  lines: IchimokuLines;
  /** What the newest candle says, for notes on the chart and in the forward test. */
  note: string;
}

/** The day a candle belongs to, for `maxTradesPerDay`. */
export const ichimokuDay = (time: number) => Math.floor(time / 86_400);

/** Scans closed candles, oldest first. One trade at a time; the candle that ends one can start the next. */
export function scanIchimoku(bars: PriceBar[], params: StrategyParams = {}): IchimokuScan {
  const settings = resolveIchimokuSettings(params);
  const lines = ichimokuLines(bars, settings);
  const trades: IchimokuTrade[] = [];
  let busyUntil = -1;
  const entriesOn = new Map<number, number>();
  let note = 'Not enough candles for the cloud yet.';
  for (let i = 0; i < bars.length; i += 1) {
    const now = cloudSide(lines, i);
    if (now) note = `Span A is ${now === 'BUY' ? 'above' : 'below'} span B: waiting for the next cross.`;
    const setup = i < busyUntil ? null : ichimokuEntry(bars, lines, i, settings);
    if (!setup) continue;
    const { side, stopLoss, skipped } = setup;
    if (skipped) {
      note = `${side} skipped: ${skipped}.`;
      continue;
    }
    const day = ichimokuDay(bars[i].time);
    const taken = entriesOn.get(day) ?? 0;
    if (settings.maxTradesPerDay > 0 && taken >= settings.maxTradesPerDay) {
      note = `${side} skipped: ${settings.maxTradesPerDay} trades were already taken today.`;
      continue;
    }
    entriesOn.set(day, taken + 1);
    const { exitIndex, ...trade } = followTrade(bars, lines, i, side, stopLoss, settings.slTrail);
    trades.push(trade);
    busyUntil = exitIndex;
    note = `${side}: span A crossed ${side === 'BUY' ? 'above' : 'below'} span B. SL at the ${side === 'BUY' ? 'low' : 'high'} of the candle before; exit when they cross back.`;
  }
  return { trades, lines, note };
}
