import { scanSmartSrBreakoutSetups } from './smart-sr-breakout.strategy';
import { PriceBar } from './strategy.types';

function bar(time: number, o: number, h: number, l: number, c: number): PriceBar {
  return { time, open: o, high: h, low: l, close: c };
}

function flatSeries(base: number, count: number, stepSec: number, start = 1_700_000_000): PriceBar[] {
  const out: PriceBar[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = start + i * stepSec;
    out.push(bar(t, base, base + 2, base - 2, base));
  }
  return out;
}

describe('smart-sr-breakout.strategy', () => {
  it('returns setups without throwing on minimal synthetic MTF data', () => {
    const m5 = flatSeries(2650, 120, 300, 1_700_000_000);
    const m15 = flatSeries(2650, 80, 900, 1_700_000_000);
    const h1 = flatSeries(2650, 40, 3600, 1_600_000_000);
    const h4 = flatSeries(2650, 30, 14_400, 1_500_000_000);
  const h4Break = h4.length - 5;
  h4[h4Break] = bar(h4[h4Break].time, 2650, 2700, 2640, 2695);
    const setups = scanSmartSrBreakoutSetups({ m5, m15, h1, h4 }, {}, 'XAUUSD', 15);
    expect(Array.isArray(setups)).toBe(true);
  });
});