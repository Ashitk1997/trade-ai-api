import { reconcileChartTimeframe } from './strategy-bar-timeframe.util';
import type { PriceBar } from './strategy.types';

function m1Bars(count: number, start = 1_700_000_000): PriceBar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: start + index * 60,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
  }));
}

function m5Bars(count: number, start = 1_700_000_000): PriceBar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: start + index * 300,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
  }));
}

describe('reconcileChartTimeframe', () => {
  it('keeps the requested tf when bar spacing matches', () => {
    expect(reconcileChartTimeframe(5, m5Bars(20))).toBe(5);
    expect(reconcileChartTimeframe(15, m5Bars(20))).toBe(5);
  });

  it('detects M1 spacing when M5 was requested', () => {
    expect(reconcileChartTimeframe(5, m1Bars(40))).toBe(1);
  });
});
