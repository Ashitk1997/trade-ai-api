import { LsfDayLevels, LsfDayMode, LsfSettings, LsfTradingDay, PriceBar } from './types';

export const DAY_SEC = 86_400;
const IST_OFFSET_SEC = 19_800;
/** How many earlier days to search for a usable previous day (holidays, short stubs). */
const PREVIOUS_DAY_SEARCH = 7;

/** Label from the middle of the day, so a broker offset of up to ±12 h never shifts the date. */
export function tradingDayKey(start: number): string {
  return new Date((start + DAY_SEC / 2) * 1000).toISOString().slice(0, 10);
}

function largestAtOrBelow(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= value) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Start of the trading day containing `time`.
 * BROKER: the broker's D1 candle open times are the boundaries (server midnight, whatever its offset).
 * Past the last D1 candle, days continue in 24 h steps. Without D1 data, UTC-encoded server midnight.
 * IST: India calendar midnight.
 */
export function resolveDayStart(time: number, mode: LsfDayMode, d1Opens: number[]): number | null {
  if (mode === 'IST') {
    return Math.floor((time + IST_OFFSET_SEC) / DAY_SEC) * DAY_SEC - IST_OFFSET_SEC;
  }
  if (!d1Opens.length) return Math.floor(time / DAY_SEC) * DAY_SEC;
  const index = largestAtOrBelow(d1Opens, time);
  if (index < 0) return null;
  const open = d1Opens[index];
  if (index === d1Opens.length - 1 && time >= open + DAY_SEC) {
    return open + Math.floor((time - open) / DAY_SEC) * DAY_SEC;
  }
  return open;
}

export function sortUniqueBars(bars: PriceBar[]): PriceBar[] {
  const byTime = new Map<number, PriceBar>();
  for (const bar of bars) {
    if (Number.isFinite(bar.time) && Number.isFinite(bar.high) && Number.isFinite(bar.low)) byTime.set(bar.time, bar);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export interface TradingDayIndex {
  days: LsfTradingDay[];
  /** Day index per bar, -1 when the bar is before the first known D1 candle. */
  dayIndexByBar: number[];
}

/**
 * Groups signal-timeframe candles into trading days. Ranges of completed days come from the broker D1
 * candle when one opens exactly at the day start (BROKER mode), otherwise from the candles themselves.
 * The last day is completed only when `nowSec` has passed its end, so a forming day is never a "previous day".
 */
export function buildTradingDays(
  bars: PriceBar[],
  d1Bars: PriceBar[],
  settings: Pick<LsfSettings, 'dayMode' | 'skipShortDays' | 'minTradingDayHours'>,
  periodSec: number,
  nowSec?: number,
): TradingDayIndex {
  const d1 = sortUniqueBars(d1Bars);
  const d1Opens = d1.map((bar) => bar.time);
  const d1ByOpen = new Map(d1.map((bar) => [bar.time, bar]));
  const days: LsfTradingDay[] = [];
  const dayIndexByBar: number[] = new Array(bars.length).fill(-1);

  let current: LsfTradingDay | null = null;
  bars.forEach((bar, barIndex) => {
    const start = resolveDayStart(bar.time, settings.dayMode, d1Opens);
    if (start === null) return;
    if (!current || current.start !== start) {
      current = {
        index: days.length,
        key: tradingDayKey(start),
        start,
        firstBarTime: bar.time,
        lastBarClose: bar.time + periodSec,
        high: bar.high,
        low: bar.low,
        barCount: 0,
        coverageSec: 0,
        completed: false,
        short: false,
        partial: false,
        source: 'M15',
      };
      days.push(current);
    }
    current.high = Math.max(current.high, bar.high);
    current.low = Math.min(current.low, bar.low);
    current.lastBarClose = bar.time + periodSec;
    current.coverageSec = current.lastBarClose - current.firstBarTime;
    current.barCount += 1;
    dayIndexByBar[barIndex] = current.index;
  });

  days.forEach((day, index) => {
    const isLast = index === days.length - 1;
    day.completed = !isLast || (nowSec !== undefined && nowSec >= day.start + DAY_SEC);
    const daily = settings.dayMode === 'BROKER' ? d1ByOpen.get(day.start) : undefined;
    if (daily && day.completed) {
      day.high = daily.high;
      day.low = daily.low;
      day.source = 'D1';
    }
    // The first day in the window may start mid-session: its own coverage says nothing.
    day.partial = index === 0 && day.source !== 'D1';
    day.short = settings.skipShortDays
      && day.completed
      && index > 0
      && day.coverageSec < settings.minTradingDayHours * 3600;
  });

  return { days, dayIndexByBar };
}

/** PDH/PDL for `dayIndex`: the closest earlier completed day that is neither short nor partial. */
export function resolvePreviousDayLevels(days: LsfTradingDay[], dayIndex: number): LsfDayLevels | null {
  const day = days[dayIndex];
  if (!day) return null;
  for (let j = dayIndex - 1; j >= 0 && j >= dayIndex - PREVIOUS_DAY_SEARCH; j -= 1) {
    const prior = days[j];
    if (!prior.completed || prior.short || prior.partial) continue;
    if (!(prior.high > prior.low)) continue;
    return {
      dayIndex,
      dayKey: day.key,
      dayStart: day.start,
      pdh: prior.high,
      pdl: prior.low,
      previousDayKey: prior.key,
      previousDayStart: prior.start,
      source: prior.source,
    };
  }
  return null;
}
