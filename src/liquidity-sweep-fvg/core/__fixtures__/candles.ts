import type { PriceBar } from '../types';

export const M15 = 900;
export const DAY = 86_400;

/** Monday 2026-01-05 00:00 (server time encoded as UTC). */
export const MON = Date.UTC(2026, 0, 5) / 1000;
export const TUE = MON + DAY;
export const WED = TUE + DAY;

export type Ohlc = [open: number, high: number, low: number, close: number];

export function bar(time: number, [open, high, low, close]: Ohlc): PriceBar {
  return { time, open, high, low, close };
}

/** Quiet candles that never form a gap: identical overlapping ranges around `mid`. */
export function flatBars(start: number, count: number, mid: number, halfRange = 1): PriceBar[] {
  return Array.from({ length: count }, (_, i) => bar(start + i * M15, [mid, mid + halfRange, mid - halfRange, mid]));
}

/** Consecutive scripted candles from `start`. */
export function scripted(start: number, rows: Ohlc[]): PriceBar[] {
  return rows.map((row, i) => bar(start + i * M15, row));
}

/** A full trading day: scripted candles first, then quiet filler up to `total` candles. */
export function day(start: number, rows: Ohlc[], fillerMid: number, total = 92): PriceBar[] {
  const head = scripted(start, rows);
  return [...head, ...flatBars(start + head.length * M15, Math.max(0, total - head.length), fillerMid)];
}

export function d1(time: number, high: number, low: number): PriceBar {
  return { time, open: (high + low) / 2, high, low, close: (high + low) / 2 };
}

/**
 * Monday: range 2000–2050 (D1). Tuesday script:
 *  b0 normal · b1 PDL sweep (low 1995) · b2 · b3 bullish FVG 2012–2015 (k-2 = sweep candle)
 *  b4 no fill · b5 BUY limit fill 2015 · b6 TP 2050 hit + PDH sweep (high 2051)
 *  b7..b9 bearish FVG 2042–2046 · b10 SELL limit fill 2042 · b11 TP 2000 hit
 */
export const TUESDAY_BOTH_SIDES: Ohlc[] = [
  [2025, 2028, 2022, 2024],
  [2010, 2012, 1995, 2005],
  [2006, 2014, 2004, 2013],
  [2016, 2022, 2015, 2021],
  [2021, 2023, 2018, 2019],
  [2019, 2020, 2014, 2017],
  [2030, 2051, 2029, 2049],
  [2049, 2050, 2046, 2047],
  [2045, 2046, 2040, 2041],
  [2039, 2042, 2036, 2037],
  [2037, 2043, 2035, 2038],
  [2036, 2037, 1999, 2001],
];

export function bothSidesFixture() {
  const bars = [...flatBars(MON, 92, 2025), ...day(TUE, TUESDAY_BOTH_SIDES, 2001)];
  const daily = [d1(MON, 2050, 2000), d1(TUE, 2051, 1995)];
  return { bars, daily };
}
