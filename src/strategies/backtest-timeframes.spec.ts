import { applyBacktestRunOptions, barPeriodSeconds, collectSetups, resolveBacktestRunPreset, scalpStopTimeframe } from './backtest-report';
import { openingRange } from '../india/strategy/opening-range-retest';
import { settingsProblem, STRATEGIES } from '../india/strategy/strategy.registry';
import { TIMEFRAMES } from '../india/strategy/strategy.types';
import { STRATEGY_CATALOG } from './strategy-catalog';
import type { PriceBar, StrategyId } from './strategy.types';

const START = Date.parse('2026-06-10T09:15:00+05:30') / 1000;
const flat = (count: number, step: number): PriceBar[] =>
  Array.from({ length: count }, (_, i) => ({ time: START + i * step, open: 100, high: 101 + i, low: 99 - i, close: 100 }));

describe('Backtest timeframes', () => {
  it('runs every gold strategy on the chosen timeframe, and on its own without one', () => {
    for (const id of STRATEGY_CATALOG.map((row) => row.id as StrategyId)) {
      const preset = resolveBacktestRunPreset(id);
      expect(applyBacktestRunOptions(preset, {})).toEqual(preset);
      for (const timeframe of [1, 5, 15, 16385, 16388, 16408]) {
        expect(applyBacktestRunOptions(preset, { timeframe }).timeframe).toBe(timeframe);
      }
    }
  });

  it('reads the Gold Scalp SL from the frame below the signal candle', () => {
    expect([1, 5, 15, 16385, 16388, 16408].map(scalpStopTimeframe)).toEqual([1, 1, 5, 15, 16385, 16388]);
  });

  it('takes the Gold Scalp SL from the last smaller candle inside the signal candle', () => {
    const timeframe = 15;
    const h4 = [0, 1, 2].map((i) => ({ time: START + i * barPeriodSeconds(timeframe), open: 100, high: 106, low: 99, close: 105 }));
    const h1 = Array.from({ length: 9 }, (_, i) => ({ time: START + i * 300, open: 100, high: 106, low: 90 + i, close: 105 }));
    const [first] = collectSetups({
      preset: { ...resolveBacktestRunPreset('GOLD_SCALP'), timeframe }, symbol: 'XAUUSD',
      params: { slBufferPoints: 1, stopLossPoints: 10 }, bars: h4, goldScalpBars: { h4, h1 }, fromSec: START,
    });
    // The third 5-minute candle (low 92) is the last one inside the first 15 minutes.
    expect(first).toMatchObject({ side: 'BUY', stopLoss: 91, timeframe: 'M15' });
  });

  it('lets an India backtest use any timeframe, while live keeps the limits', () => {
    for (const { id } of STRATEGIES) {
      for (const timeframe of TIMEFRAMES) expect(settingsProblem(id, timeframe, 2, {}, true)).toBeNull();
    }
    expect(settingsProblem('OPENING_RANGE_RETEST', 15, 2)).toMatch(/5 min/);
  });

  it('builds the 09:15 to 09:30 range from candles of any length', () => {
    expect(openingRange(flat(20, 60), 1)).toEqual({ high: 115, low: 85, next: 15 });
    expect(openingRange(flat(5, 300), 5)).toEqual({ high: 103, low: 97, next: 3 });
    expect(openingRange(flat(2, 900), 15)).toEqual({ high: 101, low: 99, next: 1 });
    expect(openingRange(flat(2, 3600), 60)).toEqual({ high: 101, low: 99, next: 1 });
  });
});
