jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: Function) => target,
}));

import { PriceHistoryCacheService } from './price-history-cache.service';

describe('PriceHistoryCacheService', () => {
  it('dedupes in-flight loads for the same key', async () => {
    const cache = new PriceHistoryCacheService();
  let calls = 0;
    const bars = [{ time: 1, open: 1, high: 1, low: 1, close: 1 }];
    const load = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return bars;
    };
    const input = { symbol: 'XAUUSD', timeframe: 5, maxBars: 100 };
    const [a, b] = await Promise.all([
      cache.getOrLoad('terminal-1', input, load),
      cache.getOrLoad('terminal-1', input, load),
    ]);
    expect(calls).toBe(1);
    expect(a).toEqual(bars);
    expect(b).toEqual(bars);

    const cached = await cache.getOrLoad('terminal-1', input, load);
    expect(calls).toBe(1);
    expect(cached).toEqual(bars);
  });
});
