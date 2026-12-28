import type { PriceBar } from './strategy.types';

/** Broker server time minus UTC, in seconds, at a UTC time. */
export type ServerOffset = (utc: number) => number;

/** US daylight saving: second Sunday of March 07:00 UTC to first Sunday of November 06:00 UTC. */
function isUsDst(utc: number): boolean {
  const year = new Date(utc * 1000).getUTCFullYear();
  const sunday = (month: number, nth: number, hour: number) => {
    const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
    return Date.UTC(year, month, 1 + ((7 - first) % 7) + (nth - 1) * 7, hour) / 1000;
  };
  return utc >= sunday(2, 2, 7) && utc < sunday(10, 1, 6);
}

/** The usual MT5 server clock (UTC+2, +3 in US summer): its day starts at 17:00 New York. */
export const defaultServerOffset: ServerOffset = (utc) => (isUsDst(utc) ? 10_800 : 7_200);

/** The offset seen at the broker. When it is the usual clock, that clock's summer time is followed as well. */
export function serverOffsetFrom(seen?: { offsetSec: number; at: number }): ServerOffset {
  if (!seen || seen.offsetSec === defaultServerOffset(seen.at)) return defaultServerOffset;
  return () => seen.offsetSec;
}

/** Friday 17:00 to Sunday 17:00 New York: a late price of a free source then is not a trading day. */
export function isForexWeekend(utc: number): boolean {
  const day = new Date((utc + defaultServerOffset(utc)) * 1000).getUTCDay();
  return day === 6 || day === 0;
}

/** Gold's own closing time: 17:00 to 18:00 New York every day and the weekend (5 minutes of margin). */
export function isGoldClosed(utc: number): boolean {
  const ny = new Date((utc + defaultServerOffset(utc) - 7 * 3_600) * 1000);
  const day = ny.getUTCDay();
  const minute = ny.getUTCHours() * 60 + ny.getUTCMinutes();
  if (day === 6) return true;
  if (day === 0) return minute < 18 * 60 + 5;
  if (day === 5 && minute >= 16 * 60 + 55) return true;
  return minute >= 16 * 60 + 55 && minute < 18 * 60 + 5;
}

/**
 * Builds candles of `periodSec` from smaller UTC ones, cut on the broker's server clock as MT5 cuts them. `time` is
 * server time and `timeUtc` real UTC, the same as MetaRPC candles, so both sources can follow each other.
 */
export function toServerBars(bars: PriceBar[], periodSec: number, offsetAt: ServerOffset): PriceBar[] {
  const out: PriceBar[] = [];
  for (const bar of bars) {
    const offset = offsetAt(bar.time);
    const time = Math.floor((bar.time + offset) / periodSec) * periodSec;
    const last = out[out.length - 1];
    if (last && last.time === time) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
    } else if (!last || time > last.time) {
      out.push({ time, timeUtc: time - offset, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
    }
  }
  return out;
}
