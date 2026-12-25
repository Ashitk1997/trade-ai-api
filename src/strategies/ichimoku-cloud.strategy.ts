/**
 * ICHIMOKU_CLOUD — any symbol, any timeframe. Only closed candles are read and only prices, so it works for every market.
 * Lines as TradingView draws them (9 / 26 / 52 / 26): the cloud is shifted 25 candles ahead, the lagging line 25 back.
 * BUY (SELL is the mirror), at the close of the first candle where all are true:
 *   close above the cloud · conversion line above base line · cloud ahead is green · lagging line free: close above the
 *   highs of the 5 candles on each side of the place where it is drawn (and of the one there), and above the cloud there.
 * No trade while the market consolidates (thin cloud, flat base line or repeated line crosses), or when the stop would
 * be too far away.
 * SL: beyond the far side of the cloud at entry plus a small ATR buffer; it does not move.
 * Exit, on candle closes: 33% when a candle closes beyond the conversion line, 33% beyond the base line; a close back
 * in the cloud closes everything left. One trade at a time.
 */
import type { PriceBar, StrategyParams } from './strategy.types';

export const ICHIMOKU_ID = 'ICHIMOKU_CLOUD';

/** Part of the position closed at the conversion line and at the base line; the rest closes at the cloud. */
const LEG_SHARES = { CONVERSION: 0.33, BASE: 0.33, CLOUD: 0.34 } as const;
const ATR_PERIOD = 14;
/** Candles on each side of the lagging line that must be out of its way. */
const LAGGING_REACH = 5;

export interface IchimokuSettings {
  conversionPeriod: number;
  basePeriod: number;
  spanBPeriod: number;
  displacement: number;
  /** SL distance beyond the cloud, in ATR. */
  slBufferAtr: number;
  /** No trade when the SL is further from the entry than this many ATR (0 = no limit). */
  maxStopAtr: number;
  /** No trade when the SL is further than this many price points (0 = no limit). */
  maxStopPoints: number;
  /** 1 = skip consolidation. */
  rangeFilter: boolean;
  /** 1 = the lagging line must be free of the candles around it and of the cloud; 0 = only of its own candle. */
  strictLagging: boolean;
  minCloudAtr: number;
  /** The base line must have moved at least this many ATR over the last 9 candles. */
  minBaseMoveAtr: number;
  /** Most conversion/base crosses in the last 26 candles. */
  maxCrosses: number;
  /** Take only these setups; params: 0 = both, 1 = BUY, 2 = SELL. */
  onlySide?: 'BUY' | 'SELL';
  /** Most entries in one day of the candles' clock (0 = no limit). */
  maxTradesPerDay: number;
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
    slBufferAtr: read(params.slBufferAtr, 0.2, 0),
    maxStopAtr: read(params.maxStopAtr, 5, 0),
    maxStopPoints: read(params.maxStopPoints, 0, 0),
    rangeFilter: read(params.rangeFilter, 1, 0) >= 1,
    strictLagging: read(params.strictLagging, 1, 0) >= 1,
    minCloudAtr: read(params.minCloudAtr, 0.5, 0),
    minBaseMoveAtr: read(params.minBaseMoveAtr, 0.25, 0),
    maxCrosses: read(params.maxCrosses, 2, 0),
    ...(params.tradeSide === 1 ? { onlySide: 'BUY' as const } : params.tradeSide === 2 ? { onlySide: 'SELL' as const } : {}),
    maxTradesPerDay: Math.floor(read(params.maxTradesPerDay, 0, 0)),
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

/**
 * The lagging line (Chikou) of candle `i` is free: the close is beyond every candle around the place where the line is
 * drawn, and beyond the cloud there. Without the strict rule only that one candle counts.
 */
function laggingFree(bars: PriceBar[], lines: IchimokuLines, i: number, side: Side, settings: IchimokuSettings): boolean {
  const at = i - lines.shift;
  if (at < 0) return false;
  const { close } = bars[i];
  const reach = settings.strictLagging ? LAGGING_REACH : 0;
  // Never candle `i` itself or later ones, whatever the periods are.
  for (let j = Math.max(0, at - reach); j <= Math.min(at + reach, i - 1); j += 1) {
    if (side === 'BUY' ? close <= bars[j].high : close >= bars[j].low) return false;
  }
  if (!settings.strictLagging) return true;
  // NaN (no cloud there yet) is not free.
  return side === 'BUY'
    ? close > Math.max(lines.cloudA[at], lines.cloudB[at]) : close < Math.min(lines.cloudA[at], lines.cloudB[at]);
}

function trendSide(bars: PriceBar[], lines: IchimokuLines, i: number, settings: IchimokuSettings): Side | null {
  const { conversion, base, cloudA, cloudB, aheadA, aheadB } = lines;
  // NaN (not enough history) fails every comparison below.
  if (i < 0 || Number.isNaN(cloudB[i]) || Number.isNaN(cloudA[i])) return null;
  const { close } = bars[i];
  const side = close > Math.max(cloudA[i], cloudB[i]) && conversion[i] > base[i] && aheadA[i] > aheadB[i] ? 'BUY'
    : close < Math.min(cloudA[i], cloudB[i]) && conversion[i] < base[i] && aheadA[i] < aheadB[i] ? 'SELL' : null;
  return side && laggingFree(bars, lines, i, side, settings) ? side : null;
}

/** Why candle `i` counts as consolidation, or null when the market is trending. */
export function consolidationReason(lines: IchimokuLines, i: number, settings: IchimokuSettings): string | null {
  const atr = lines.atr[i];
  if (!(atr > 0)) return 'no price movement';
  if (Math.abs(lines.cloudA[i] - lines.cloudB[i]) < settings.minCloudAtr * atr) return 'thin cloud';
  const before = lines.base[i - 9];
  if (!(Math.abs(lines.base[i] - before) >= settings.minBaseMoveAtr * atr)) return 'flat base line';
  let crosses = 0;
  let side = 0;
  for (let j = Math.max(0, i - 26); j <= i; j += 1) {
    const now = Math.sign(lines.conversion[j] - lines.base[j]);
    if (!now) continue;
    if (side && now !== side) crosses += 1;
    side = now;
  }
  return crosses > settings.maxCrosses ? 'lines keep crossing' : null;
}

export interface IchimokuEntry {
  side: Side;
  stopLoss: number;
  /** Set when the setup is not traded because its SL is too far away. */
  skipped?: string;
}

/** Trend side of candle `i` when it is not consolidation. */
function tradableSide(bars: PriceBar[], lines: IchimokuLines, i: number, settings: IchimokuSettings): Side | null {
  const side = trendSide(bars, lines, i, settings);
  return side && settings.rangeFilter && consolidationReason(lines, i, settings) ? null : side;
}

/** The setup candle `i` completes: the first candle on which every condition is true. */
export function ichimokuEntry(bars: PriceBar[], lines: IchimokuLines, i: number, settings: IchimokuSettings): IchimokuEntry | null {
  const side = tradableSide(bars, lines, i, settings);
  if (!side || side === tradableSide(bars, lines, i - 1, settings)) return null;
  if (settings.onlySide && side !== settings.onlySide) return null;
  const dir = side === 'BUY' ? 1 : -1;
  const farCloud = side === 'BUY' ? Math.min(lines.cloudA[i], lines.cloudB[i]) : Math.max(lines.cloudA[i], lines.cloudB[i]);
  const stopLoss = farCloud - dir * settings.slBufferAtr * lines.atr[i];
  const risk = Math.abs(bars[i].close - stopLoss);
  let skipped: string | undefined;
  if (settings.maxStopAtr > 0 && risk > settings.maxStopAtr * lines.atr[i]) {
    skipped = `SL is ${(risk / lines.atr[i]).toFixed(1)} ATR away (limit ${settings.maxStopAtr})`;
  } else if (settings.maxStopPoints > 0 && risk > settings.maxStopPoints) {
    skipped = `SL is wider than ${settings.maxStopPoints} points`;
  }
  return { side, stopLoss, ...(skipped ? { skipped } : {}) };
}

export type IchimokuPart = keyof typeof LEG_SHARES;

/** Which parts leave when candle `i` closes. A close back in the cloud (or beyond it) takes everything that is left. */
export function ichimokuExits(bars: PriceBar[], lines: IchimokuLines, i: number, side: Side): IchimokuPart[] {
  const dir = side === 'BUY' ? 1 : -1;
  const beyond = (level: number) => (bars[i].close - level) * dir < 0;
  const nearCloud = side === 'BUY' ? Math.max(lines.cloudA[i], lines.cloudB[i]) : Math.min(lines.cloudA[i], lines.cloudB[i]);
  return [
    ...(beyond(lines.conversion[i]) ? ['CONVERSION' as const] : []),
    ...(beyond(lines.base[i]) ? ['BASE' as const] : []),
    ...(beyond(nearCloud) ? ['CLOUD' as const] : []),
  ];
}

export type IchimokuExitReason = 'CONVERSION' | 'BASE' | 'CLOUD' | 'STOP_LOSS';

export interface IchimokuLeg {
  share: number;
  price: number;
  time: number;
  reason: IchimokuExitReason;
}

export interface IchimokuTrade {
  side: Side;
  /** Open time of the signal candle; the entry is at its close. */
  time: number;
  entry: number;
  stopLoss: number;
  /** Parts closed so far, in order (their shares add up to 1 once the trade is closed). */
  legs: IchimokuLeg[];
  /** Any part still running. */
  open: boolean;
  /** Average exit price of the whole trade (a running part is valued at the last close). */
  exitPrice: number;
  exitTime: number;
  /** Points of the whole position, before costs. */
  points: number;
  maxFavorablePrice: number;
  maxFavorablePoints: number;
}

function followTrade(
  bars: PriceBar[], lines: IchimokuLines, start: number, side: Side, stopLoss: number,
): IchimokuTrade & { exitIndex: number } {
  const dir = side === 'BUY' ? 1 : -1;
  const entry = bars[start].close;
  const running = new Map<IchimokuPart, number>([
    ['CONVERSION', LEG_SHARES.CONVERSION], ['BASE', LEG_SHARES.BASE], ['CLOUD', LEG_SHARES.CLOUD],
  ]);
  const legs: IchimokuLeg[] = [];
  let best = entry;
  let i = start;
  const closeLeg = (name: IchimokuPart, price: number, reason: IchimokuExitReason) => {
    const share = running.get(name);
    if (share === undefined) return;
    running.delete(name);
    legs.push({ share, price, time: bars[i].time, reason });
  };
  while (running.size && i + 1 < bars.length) {
    i += 1;
    const bar = bars[i];
    const adverse = side === 'BUY' ? bar.low : bar.high;
    if ((adverse - stopLoss) * dir <= 0) {
      // A candle that opens beyond the stop fills at its open, not at the stop.
      const price = (bar.open - stopLoss) * dir < 0 ? bar.open : stopLoss;
      for (const name of [...running.keys()]) closeLeg(name, price, 'STOP_LOSS');
      break;
    }
    const favorable = side === 'BUY' ? bar.high : bar.low;
    if ((favorable - best) * dir > 0) best = favorable;
    for (const part of ichimokuExits(bars, lines, i, side)) {
      for (const name of part === 'CLOUD' ? [...running.keys()] : [part]) closeLeg(name, bar.close, part);
    }
  }
  const last = bars[bars.length - 1];
  const open = running.size > 0;
  const runningShare = [...running.values()].reduce((sum, share) => sum + share, 0);
  const exitPrice = legs.reduce((sum, leg) => sum + leg.share * leg.price, runningShare * last.close);
  return {
    side, time: bars[start].time, entry, stopLoss, legs, open, exitPrice,
    exitTime: open ? last.time : bars[i].time,
    points: (exitPrice - entry) * dir,
    maxFavorablePrice: best,
    maxFavorablePoints: (best - entry) * dir,
    exitIndex: open ? bars.length : i,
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

/** Scans closed candles, oldest first. A new setup is taken only after the previous trade has closed. */
export function scanIchimoku(bars: PriceBar[], params: StrategyParams = {}): IchimokuScan {
  const settings = resolveIchimokuSettings(params);
  const lines = ichimokuLines(bars, settings);
  const trades: IchimokuTrade[] = [];
  let busyUntil = -1;
  const entriesOn = new Map<number, number>();
  let note = 'Not enough candles for the cloud yet.';
  for (let i = 0; i < bars.length; i += 1) {
    const trend = trendSide(bars, lines, i, settings);
    const blocked = trend && settings.rangeFilter ? consolidationReason(lines, i, settings) : null;
    if (!Number.isNaN(lines.cloudB[i])) {
      note = blocked ? `Consolidation (${blocked}): no trade.` : trend ? `${trend} trend, no new entry.` : 'Conditions not aligned: no trade.';
    }
    const setup = i <= busyUntil ? null : ichimokuEntry(bars, lines, i, settings);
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
    const { exitIndex, ...trade } = followTrade(bars, lines, i, side, stopLoss);
    trades.push(trade);
    busyUntil = exitIndex;
    note = `${side}: closed ${side === 'BUY' ? 'above' : 'below'} the cloud with all lines aligned. SL beyond the cloud; exit 33% at the conversion line, 33% at the base line, the rest at the cloud.`;
  }
  return { trades, lines, note };
}
