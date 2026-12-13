import { PriceBar } from '../strategy.types';
import { scanSmcGold } from './smc-gold.strategy';
import { SmcBarSet } from './smc.types';

function bar(time: number, open: number, high: number, low: number, close: number): PriceBar {
  return { time, open, high, low, close };
}

const params = {
  swingLeft: 1,
  swingRight: 1,
  displacementMultiplier: 1.5,
  minFvgTicks: 2,
  tickSize: 0.01,
  slBufferTicks: 5,
  obToleranceTicks: 50,
  maxSpreadTicks: 80,
  h1SetupExpiryCandles: 8,
  m5EntryExpiryCandles: 12,
};

function buyFixture(): SmcBarSet {
  const base = 1_700_000_000;
  const h4: PriceBar[] = [];
  const h4Base = base - 20 * 14_400;
  const h4Bars: Array<[number, number, number, number]> = [
    [100, 101, 99, 100],
    [100, 100.5, 90, 99],
    [99, 100, 95, 98],
    [98, 110, 97, 108],
    [108, 109, 100, 105],
    [105, 111, 104, 111],
    [111, 112, 106, 107],
    [107, 111, 106, 108],
    [108, 114, 107, 113],
  ];
  h4Bars.forEach((ohlc, index) => {
    h4.push(bar(h4Base + index * 14_400, ohlc[0], ohlc[1], ohlc[2], ohlc[3]));
  });

  const h1: PriceBar[] = [];
  for (let i = 0; i < 20; i += 1) h1.push(bar(base + i * 3600, 100, 100.2, 99.9, 100.05));
  h1.push(bar(base + 20 * 3600, 100, 101, 99.9, 100.4));
  h1.push(bar(base + 21 * 3600, 100.2, 100.4, 99.9, 100.1));
  h1.push(bar(base + 22 * 3600, 100.2, 100.4, 96.2, 99.4));
  h1.push(bar(base + 23 * 3600, 99.5, 102.2, 99.3, 102));
  h1.push(bar(base + 24 * 3600, 101, 101.2, 97, 98));
  h1.push(bar(base + 25 * 3600, 98, 99.5, 97.6, 99));
  h1.push(bar(base + 26 * 3600, 99, 99.4, 96.5, 98.2));

  const sweepClose = base + 27 * 3600;
  const m15Start = sweepClose - 20 * 900;
  const m15: PriceBar[] = [];
  for (let i = 0; i < 20; i += 1) m15.push(bar(m15Start + i * 900, 96, 96.05, 95.95, 96.02));
  m15.push(bar(m15Start + 20 * 900, 96, 98.5, 95.9, 98));
  m15.push(bar(m15Start + 21 * 900, 98, 98.2, 97.4, 97.6));
  m15.push(bar(m15Start + 22 * 900, 97.6, 99.2, 97.5, 99));
  m15.push(bar(m15Start + 23 * 900, 99, 99.8, 98.6, 99.2));
  m15.push(bar(m15Start + 24 * 900, 99.2, 99.4, 98.8, 99));
  m15.push(bar(m15Start + 25 * 900, 99, 100.3, 98.9, 100.2));
  m15.push(bar(m15Start + 26 * 900, 97.2, 97.3, 96.6, 96.8));
  m15.push(bar(m15Start + 27 * 900, 96.9, 98.3, 96.8, 98.2));
  m15.push(bar(m15Start + 28 * 900, 97.5, 97.9, 97.4, 97.7));
  m15.push(bar(m15Start + 29 * 900, 97.15, 97.8, 97.05, 97.55));
  m15.push(bar(m15Start + 30 * 900, 97.6, 97.9, 97.4, 97.7));

  const fvgConfirm = m15Start + 29 * 900;
  const m5: PriceBar[] = [
    bar(fvgConfirm, 97.15, 97.8, 97.05, 97.55),
    bar(fvgConfirm + 300, 97.6, 97.9, 97.4, 97.7),
  ];
  return { h4, h1, m15, m5 };
}

describe('SMC Gold Pro', () => {
  it('builds buy signals with a 10 point stop, TP1 at 15, and TP2 at 20', () => {
    const scan = scanSmcGold(buyFixture(), params);
    expect(scan.signals.length).toBeGreaterThan(0);
    for (const signal of scan.signals) {
      expect(signal.side).toBe('BUY');
      expect(signal.stopLoss).toBeCloseTo(signal.entryPrice - 10, 5);
      expect(signal.takeProfit1).toBeCloseTo(signal.entryPrice + 15, 5);
      expect(signal.takeProfit).toBeCloseTo(signal.entryPrice + 20, 5);
    }
    expect(new Set(scan.signals.map((item) => item.fvgId)).size).toBe(scan.signals.length);
  });

  it('does not confirm an entry from a candle that is not closed yet', () => {
    const full = buyFixture();
    const cut = full.m15.slice(0, -2);
    const early = scanSmcGold({ ...full, m15: cut }, params);
    const lastClose = cut.at(-1)!.time + 900;
    for (const signal of early.signals) {
      expect(signal.confirmTime).toBeLessThanOrEqual(lastClose);
    }
    expect(scanSmcGold(full, params).signals.length).toBeGreaterThan(early.signals.length);
  });
});
