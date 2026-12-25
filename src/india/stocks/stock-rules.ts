import {
  consolidationReason, ichimokuEntry, ichimokuExits, IchimokuLines, ichimokuLines, IchimokuPart, resolveIchimokuSettings, scanIchimoku,
} from '../../strategies/ichimoku-cloud.strategy';
import { istClock, SESSION_CLOSE, SESSION_OPEN } from '../market/session';
import type { Bar } from '../strategy/strategy.types';

export const DAY_TF = 1440;
/** A week from Monday and a calendar month. The numbers are only names; the candles follow the calendar. */
export const WEEK_TF = 10_080;
export const MONTH_TF = 43_200;
/** 15, 30 and 60 minutes, one day, one week and one month: these have signals and alerts. */
export const STOCK_TIMEFRAMES = [15, 30, 60, DAY_TF, WEEK_TF, MONTH_TF] as const;
export type StockTimeframe = (typeof STOCK_TIMEFRAMES)[number];
/** Only the results of the years: the cloud would need 81 yearly candles, and no stock has them. */
export const YEAR_TF = 525_600;
export const PAGE_TIMEFRAMES = [...STOCK_TIMEFRAMES, YEAR_TF] as const;
/** The day candle is read after the close, when its price no longer moves. */
export const DAY_READY = SESSION_CLOSE + 15 * 60;
/** The cloud needs 77 candles; with fewer than this a new listing has no signal yet. */
export const MIN_BARS = 80;

export const STOCK_SETTINGS = resolveIchimokuSettings({});

/** Candles of `minutes`, from 09:15 of every day; what lies outside the session is left out. */
export function groupBars(bars: Bar[], minutes: number): Bar[] {
  const size = minutes * 60;
  const out: Bar[] = [];
  for (const bar of bars) {
    const { midnight, seconds } = istClock(bar.time);
    if (seconds < SESSION_OPEN || seconds >= SESSION_CLOSE) continue;
    const time = midnight + SESSION_OPEN + Math.floor((seconds - SESSION_OPEN) / size) * size;
    const last = out[out.length - 1];
    if (last?.time === time) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
    } else out.push({ ...bar, time });
  }
  return out;
}

/**
 * Start of the newest candle that has closed today, or null. The last candle of the day ends at 15:30, also when it is
 * shorter (15:15 on 30 and 60 minutes), as on TradingView.
 */
export function lastClosedStockBar(now: number, timeframe: number): number | null {
  const { midnight, seconds, weekday } = istClock(now);
  if (weekday === 0 || weekday === 6) return null;
  if (timeframe === DAY_TF) return seconds >= DAY_READY ? midnight : null;
  if (timeframe > DAY_TF) {
    // When the last weekday is a holiday no price arrives that day, and the next trading day closes the candle.
    const start = periodStart(now, timeframe);
    const nextWeekday = midnight + (weekday === 5 ? 3 : 1) * DAY_S;
    return seconds >= DAY_READY && periodStart(nextWeekday, timeframe) !== start ? start : periodStart(start - 1, timeframe);
  }
  const size = timeframe * 60;
  const all = Math.ceil((SESSION_CLOSE - SESSION_OPEN) / size);
  const closed = seconds >= SESSION_CLOSE ? all : Math.floor((seconds - SESSION_OPEN) / size);
  return closed < 1 ? null : midnight + SESSION_OPEN + (closed - 1) * size;
}

const DAY_S = 86_400;

/** Start (IST midnight) of the week or month a moment is in, as in the candles of Upstox. */
export function periodStart(time: number, timeframe: number): number {
  const { day, midnight, weekday } = istClock(time);
  return midnight - (timeframe === MONTH_TF ? Number(day.slice(8)) - 1 : (weekday + 6) % 7) * DAY_S;
}

/** The close of the last weekday of a week or month that starts at `start`. */
export function periodClose(start: number, timeframe: number): number {
  if (timeframe !== MONTH_TF) return start + 4 * DAY_S + SESSION_CLOSE;
  let day = periodStart(start + 32 * DAY_S, MONTH_TF) - DAY_S;
  while ([0, 6].includes(istClock(day).weekday)) day -= DAY_S;
  return day + SESSION_CLOSE;
}

/** Week or month candles: `older` as read from Upstox, the newer ones from the day candles. The last may still be forming. */
export function longBars(older: Bar[], days: Bar[], timeframe: number): Bar[] {
  const out: Bar[] = [];
  for (const bar of days) {
    const time = periodStart(bar.time, timeframe);
    const last = out[out.length - 1];
    if (last?.time === time) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
    } else out.push({ ...bar, time });
  }
  if (!out.length) return older;
  // The first one is only a part of its week or month when the day candles start in the middle of it.
  const part = out.length > 1 && older.some((bar) => bar.time === out[0].time) ? out.slice(1) : out;
  return [...older.filter((bar) => bar.time < part[0].time), ...part];
}

/** Results of the calendar years and the range of the last 52 weeks. */
export interface StockYear {
  symbol: string;
  close: number;
  /** Close of last year; missing when the stock was listed this year. */
  base?: number;
  /** Percent of the five years before this one, newest first; null when it was not listed the whole year. */
  years: Array<number | null>;
  high: number;
  low: number;
}

export function stockYear(symbol: string, months: Bar[], days: Bar[], now: number): StockYear | null {
  const last = days[days.length - 1];
  if (!last) return null;
  const year = Number(istClock(now).day.slice(0, 4));
  const closes = new Map<number, number>();
  for (const bar of months) closes.set(Number(istClock(bar.time).day.slice(0, 4)), bar.close);
  const recent = days.filter((bar) => bar.time > now - 365 * DAY_S);
  const range = recent.length ? recent : [last];
  return {
    symbol, close: last.close, ...(closes.has(year - 1) ? { base: closes.get(year - 1) } : {}),
    years: [1, 2, 3, 4, 5].map((ago) => {
      const [from, to] = [closes.get(year - ago - 1), closes.get(year - ago)];
      return from && to ? round((to / from - 1) * 100) : null;
    }),
    high: Math.max(...range.map((bar) => bar.high)), low: Math.min(...range.map((bar) => bar.low)),
  };
}

/** Today's price so far from the last close that only a split, a bonus or a demerger explains it. */
export const isSplit = (ratio: number) => ratio < 0.7 || ratio > 1.45;

export interface PartMark {
  part: string;
  price: number;
  time: number;
}

/** A followed signal. Alerts only: nothing is bought or sold. */
export interface StockTrade {
  side: 'BUY' | 'SELL';
  /** Start of the signal candle; the entry is its close. */
  barTime: number;
  entry: number;
  stopLoss: number;
  parts: PartMark[];
  /** Start of the newest candle read. */
  readTo: number;
  exitReason?: 'CLOUD' | 'STOP_LOSS';
  exitPrice?: number;
  exitTime?: number;
}

const round = (value: number) => Math.round(value * 100) / 100;

/** Percent for or against so far or at the end: one third per part, the rest at `price`. */
export function tradePercent(trade: Pick<StockTrade, 'side' | 'entry' | 'parts'>, price: number): number {
  const sum = trade.parts.reduce((total, part) => total + part.price, 0) + price * (3 - trade.parts.length);
  return round(((sum / 3 - trade.entry) / trade.entry) * 100 * (trade.side === 'BUY' ? 1 : -1));
}

/**
 * Reads the candles after `trade.readTo` with the rules of the backtest (scanIchimoku): first the stop inside the
 * candle, then the lines at its close. Returns the trade as it is now and the parts that were new.
 */
export function followStock(trade: StockTrade, bars: Bar[], lines: IchimokuLines): { trade: StockTrade; fresh: PartMark[] } {
  const next: StockTrade = { ...trade, parts: [...trade.parts] };
  const fresh: PartMark[] = [];
  const buy = trade.side === 'BUY';
  for (let i = 0; i < bars.length && !next.exitReason; i += 1) {
    const bar = bars[i];
    if (bar.time <= next.readTo) continue;
    next.readTo = bar.time;
    if (buy ? bar.low <= next.stopLoss : bar.high >= next.stopLoss) {
      const price = buy ? Math.min(bar.open, next.stopLoss) : Math.max(bar.open, next.stopLoss);
      Object.assign(next, { exitReason: 'STOP_LOSS', exitPrice: round(price), exitTime: bar.time });
      break;
    }
    const exits = ichimokuExits(bars, lines, i, trade.side);
    if (exits.includes('CLOUD')) {
      Object.assign(next, { exitReason: 'CLOUD', exitPrice: bar.close, exitTime: bar.time });
      break;
    }
    for (const part of exits as IchimokuPart[]) {
      if (next.parts.some((one) => one.part === part)) continue;
      const mark = { part, price: bar.close, time: bar.time };
      next.parts.push(mark);
      fresh.push(mark);
    }
  }
  return { trade: next, fresh };
}

/** The signal the newest candle completes, or null. */
export function newStockTrade(bars: Bar[], lines: IchimokuLines): StockTrade | null {
  const last = bars.length - 1;
  if (last < MIN_BARS) return null;
  const entry = ichimokuEntry(bars, lines, last, STOCK_SETTINGS);
  if (!entry || entry.skipped) return null;
  return { side: entry.side, barTime: bars[last].time, entry: bars[last].close, stopLoss: round(entry.stopLoss), parts: [], readTo: bars[last].time };
}

/** The signal still running in the history when a stock is seen for the first time, so the page starts with it. */
export function runningTrade(bars: Bar[]): StockTrade | null {
  const trade = scanIchimoku(bars, {}).trades.at(-1);
  if (!trade?.open || !bars.length) return null;
  return {
    side: trade.side, barTime: trade.time, entry: trade.entry, stopLoss: round(trade.stopLoss),
    parts: trade.legs.map(({ reason, price, time }) => ({ part: reason, price, time })), readTo: bars[bars.length - 1].time,
  };
}

export type StockZone = 'ABOVE' | 'BELOW' | 'INSIDE';

/** What the watch page shows of one stock on one timeframe. */
export interface StockView {
  symbol: string;
  /** Close of the newest candle, and the lines there. */
  close: number;
  zone: StockZone;
  /** Why it counts as consolidation; missing when it trends. */
  range?: string;
  conversion: number;
  base: number;
  cloudTop: number;
  cloudBottom: number;
  signal?: { side: 'BUY' | 'SELL'; barTime: number; entry: number; stopLoss: number; parts: number };
}

export function stockView(symbol: string, bars: Bar[], lines: IchimokuLines, trade: StockTrade | null): StockView | null {
  const i = bars.length - 1;
  if (i < MIN_BARS) return null;
  const { close } = bars[i];
  const cloudTop = Math.max(lines.cloudA[i], lines.cloudB[i]);
  const cloudBottom = Math.min(lines.cloudA[i], lines.cloudB[i]);
  const range = consolidationReason(lines, i, STOCK_SETTINGS);
  return {
    symbol, close, zone: close > cloudTop ? 'ABOVE' : close < cloudBottom ? 'BELOW' : 'INSIDE', ...(range ? { range } : {}),
    conversion: round(lines.conversion[i]), base: round(lines.base[i]), cloudTop: round(cloudTop), cloudBottom: round(cloudBottom),
    ...(trade && !trade.exitReason ? {
      signal: { side: trade.side, barTime: trade.barTime, entry: trade.entry, stopLoss: trade.stopLoss, parts: trade.parts.length },
    } : {}),
  };
}

export const stockLines = (bars: Bar[]) => ichimokuLines(bars, STOCK_SETTINGS);

/**
 * A split or bonus changes all older prices. `before` and `after` are the same stock's candles from two days: the
 * factor from the old prices to the new ones, 1 when they are the same. The oldest shared candle shows all changes.
 */
export function priceFactor(before: Bar[], after: Bar[]): number {
  const closes = new Map(after.map((bar) => [bar.time, bar.close]));
  for (const bar of before) {
    const now = closes.get(bar.time);
    if (now === undefined || !(bar.close > 0)) continue;
    const factor = now / bar.close;
    return Math.abs(factor - 1) > 0.02 ? factor : 1;
  }
  return 1;
}

/** Today opened so far from yesterday's close that only a split, a bonus or a demerger explains it. */
export function splitToday(bars: Bar[], midnight: number): boolean {
  const first = bars.findIndex((bar) => bar.time >= midnight);
  if (first < 1) return false;
  return isSplit(bars[first].open / bars[first - 1].close);
}
