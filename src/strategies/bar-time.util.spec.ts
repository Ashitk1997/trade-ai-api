import { formatIst } from './backtest-report';
import { barTimeToUtc } from './bar-time.util';
import { PriceBar } from './strategy.types';

const HOUR = 3_600;
const bar = (time: number, offsetHours?: number): PriceBar => ({
  time,
  ...(offsetHours === undefined ? {} : { timeUtc: time - offsetHours * HOUR }),
  open: 1,
  high: 1,
  low: 1,
  close: 1,
});

describe('barTimeToUtc', () => {
  it('shows 12:00 on a GMT+2 server as 3:30 PM IST, not 5:30 PM', () => {
    const noonServer = Date.UTC(2026, 0, 12, 12) / 1000;
    expect(formatIst(barTimeToUtc([bar(noonServer, 2)])(noonServer))).toBe('2026-01-12 3:30 PM');
  });

  it('follows the offset across a DST change and reuses the closest one outside the candles', () => {
    const toUtc = barTimeToUtc([bar(100 * HOUR, 2), bar(200 * HOUR, 3)]);
    expect([50, 100, 150, 200, 250].map((h) => toUtc(h * HOUR) / HOUR)).toEqual([48, 98, 148, 197, 247]);
  });

  it('leaves candles without timeUtc alone', () => {
    expect(barTimeToUtc([bar(100)])(100)).toBe(100);
    expect(barTimeToUtc([])(100)).toBe(100);
  });
});
