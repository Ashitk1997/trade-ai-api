import { runBacktest } from './strategy-runner';
import { isStrategyId, PriceBar } from './strategy.types';
import { visibleStrategyCatalog } from './strategy-catalog';

describe('runBacktest', () => {
  it('rejects the removed strategy while keeping other strategies available', () => {
    expect(isStrategyId('GOLD_15M_PRICE_ACTION')).toBe(false);
    expect(isStrategyId('GOLD_SCALP')).toBe(true);
    expect(visibleStrategyCatalog().some((strategy) => strategy.id === 'GOLD_SCALP')).toBe(true);
    expect(visibleStrategyCatalog().some((strategy) => String(strategy.id) === 'GOLD_15M_PRICE_ACTION')).toBe(false);
  });

  const bars: PriceBar[] = [
    { time: 1, open: 100, high: 101, low: 99, close: 100 },
    { time: 2, open: 100, high: 102, low: 99, close: 101 },
    { time: 3, open: 101, high: 103, low: 100, close: 102 },
    { time: 4, open: 102, high: 104, low: 101, close: 103 },
    { time: 5, open: 103, high: 105, low: 102, close: 104 },
    { time: 6, open: 104, high: 106, low: 103, close: 98 },
    { time: 7, open: 98, high: 99, low: 97, close: 97 },
  ];

  it('returns a summary for momentum backtests', () => {
    const result = runBacktest({
      strategyId: 'AI_MOMENTUM',
      symbol: 'XAUUSD',
      timeframe: 5,
      bars,
      params: { movePercent: 0.5 },
    });
    expect(result.totalTrades).toBeGreaterThanOrEqual(0);
    expect(result.barsUsed).toBe(bars.length);
  });

  it('uses the selected max stop loss for Gold Scalp backtests', () => {
    const time = 1_700_000_000;
    const h4: PriceBar[] = [
      { time, open: 2660, high: 2665, low: 2640, close: 2642 },
      { time: time + 14400, open: 2643, high: 2649, low: 2642, close: 2645 },
      { time: time + 28800, open: 2645, high: 2649, low: 2643, close: 2645 },
      { time: time + 43200, open: 2645, high: 2646, low: 2639, close: 2640 },
    ];
    const h1 = Array.from({ length: 4 }, (_, i) => ({
      time: time + i * 3600, open: 2655, high: 2656, low: 2634, close: 2640,
    }));
    const run = (stopLossPoints: number) => runBacktest({
      strategyId: 'GOLD_SCALP',
      symbol: 'XAUUSD',
      timeframe: 16388,
      bars: h4,
      params: { stopLossPoints, slBufferPoints: 1 },
      goldScalpBars: { h4, h1 },
    });
    expect(run(5).trades[0].points).toBe(-5);
    expect(run(10).trades[0].points).toBe(2);
  });
});
