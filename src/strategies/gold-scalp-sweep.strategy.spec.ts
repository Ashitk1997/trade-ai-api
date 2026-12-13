import { SMC_PERIOD_SEC } from './smc/smc.types';
import { PriceBar } from './strategy.types';
import { scanGoldScalpSweepSetups } from './gold-scalp-sweep.strategy';

describe('gold scalp sweep strategy', () => {
  it('buys after low sweep + reclaim with entry on next H4 open', () => {
    const prior: PriceBar = { time: 1_700_000_000, open: 2650, high: 2660, low: 2645, close: 2655 };
    const signal: PriceBar = { time: 1_700_000_000 + SMC_PERIOD_SEC.H4, open: 2654, high: 2658, low: 2640, close: 2647 };
    const entryBar: PriceBar = {
      time: signal.time + SMC_PERIOD_SEC.H4,
      open: 2648,
      high: 2655,
      low: 2646,
      close: 2652,
    };
    const h4 = [prior, signal, entryBar];
    const h1: PriceBar[] = [];
    for (let i = 0; i < 4; i += 1) {
      const t = signal.time + i * SMC_PERIOD_SEC.H1;
      h1.push({ time: t, open: 2650 - i, high: 2651 - i, low: 2639, close: 2645 - i });
    }
    const setups = scanGoldScalpSweepSetups(h4, h1, { slBufferPoints: 1, minSweepPoints: 0.5 }, 'XAUUSD');
    expect(setups).toHaveLength(1);
    expect(setups[0].side).toBe('BUY');
    expect(setups[0].entryPrice).toBe(2648);
    expect(setups[0].reason).toContain('swept low');
  });

  it('sells after high sweep + reclaim', () => {
    const prior: PriceBar = { time: 1_700_000_000, open: 2650, high: 2665, low: 2648, close: 2660 };
    const signal: PriceBar = { time: 1_700_000_000 + SMC_PERIOD_SEC.H4, open: 2664, high: 2672, low: 2650, close: 2663 };
    const entryBar: PriceBar = {
      time: signal.time + SMC_PERIOD_SEC.H4,
      open: 2664,
      high: 2666,
      low: 2655,
      close: 2656,
    };
    const h4 = [prior, signal, entryBar];
    const h1: PriceBar[] = [];
    for (let i = 0; i < 4; i += 1) {
      const t = signal.time + i * SMC_PERIOD_SEC.H1;
      h1.push({ time: t, open: 2660 + i, high: 2671 + i, low: 2657 + i, close: 2665 + i });
    }
    const setups = scanGoldScalpSweepSetups(h4, h1, { slBufferPoints: 1, minSweepPoints: 0.5 }, 'XAUUSD');
    expect(setups[0]?.side).toBe('SELL');
    expect(setups[0].reason).toContain('swept high');
  });
});