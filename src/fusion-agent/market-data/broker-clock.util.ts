const HOUR_MS = 3_600_000;

/** Day of month of the nth Sunday (month 0-11). */
function nthSunday(year: number, month: number, nth: number): number {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + (nth - 1) * 7;
}

/**
 * MT5 candle times are the broker's server clock, not UTC: 2 hours ahead, 3 in US summer time.
 * Checked on the stored gold candles: the trading day starts at 01:00 server time before and after the US change
 * (1 November 2026), and also in the week between the European and the US change.
 */
export function brokerOffsetMs(utcMs: number): number {
  const year = new Date(utcMs).getUTCFullYear();
  const start = Date.UTC(year, 2, nthSunday(year, 2, 2), 7);
  const end = Date.UTC(year, 10, nthSunday(year, 10, 1), 6);
  return (utcMs >= start && utcMs < end ? 3 : 2) * HOUR_MS;
}

/** Real time -> the clock of the stored candles. */
export function toBrokerTime(utc: Date): Date {
  return new Date(utc.getTime() + brokerOffsetMs(utc.getTime()));
}

/** Time of a stored candle -> real time. The clock changes on a Sunday, when the market is closed. */
export function fromBrokerTime(server: Date | string): Date {
  const ms = new Date(server).getTime();
  return new Date(ms - brokerOffsetMs(ms - 2 * HOUR_MS));
}
