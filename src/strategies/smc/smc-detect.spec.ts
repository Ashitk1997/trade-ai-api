import { PriceBar } from '../strategy.types';
import { SMC_DEFAULTS } from './smc.types';
import {
  confirmedBias,
  dealingRange,
  detectFairValueGaps,
  detectStructure,
  detectSweeps,
  detectSwings,
  isDisplacement,
} from './smc-detect';

function bar(time: number, open: number, high: number, low: number, close: number): PriceBar {
  return { time, open, high, low, close };
}

describe('SMC detection', () => {
  it('confirms a swing high only after the right-side candles exist', () => {
    const bars = [
      bar(0, 1, 5, 1, 3),
      bar(60, 2, 4, 1, 3),
      bar(120, 2, 3, 1, 2),
      bar(180, 2, 9, 2, 8),
      bar(240, 2, 6, 2, 5),
      bar(300, 2, 5, 2, 4),
      bar(360, 2, 4, 1, 3),
    ];
    const swings = detectSwings(bars, 60, 3, 3);
    expect(swings.map((swing) => swing.kind)).toContain('HIGH');
    const high = swings.find((swing) => swing.kind === 'HIGH');
    expect(high?.price).toBe(9);
    expect(high?.confirmIndex).toBe(6);
    expect(detectSwings(bars.slice(0, 6), 60, 3, 3).some((swing) => swing.price === 9)).toBe(false);
  });

  it('marks the first break as CHOCH and the next same-direction break as BOS', () => {
    const bars = [
      bar(0, 10, 11, 9, 10),
      bar(60, 10, 12, 9, 11),
      bar(120, 11, 11.5, 10, 10.5),
      bar(180, 10.5, 14, 10, 13),
      bar(240, 13, 13.2, 12, 12.4),
      bar(300, 12.4, 15, 12, 14.8),
    ];
    const swings = detectSwings(bars, 60, 1, 1);
    const events = detectStructure(bars, swings, 60);
    expect(events.map((event) => `${event.kind}-${event.direction}`)).toEqual(['CHOCH-BULL', 'BOS-BULL']);
    expect(confirmedBias(events, events[0].confirmTime)).toBe('NONE');
    expect(confirmedBias(events, events[1].confirmTime)).toBe('BULL');
  });

  it('accepts a liquidity sweep only when price closes back inside the level', () => {
    const bars = [
      bar(0, 10, 11, 9, 10),
      bar(60, 10, 10.5, 8, 9),
      bar(120, 9, 10, 8.5, 9.5),
      bar(180, 9.5, 10, 7.5, 8.4),
      bar(240, 8.4, 9.2, 7.6, 8.8),
    ];
    const swings = detectSwings(bars, 60, 1, 1);
    const sweeps = detectSweeps(bars, swings, 60);
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0].direction).toBe('SELL_SIDE');
    expect(sweeps[0].extreme).toBe(7.5);
    expect(sweeps[0].level).toBe(8);

    const stillOutside = [
      bar(0, 10, 11, 9, 10),
      bar(60, 10, 10.5, 8, 9),
      bar(120, 9, 10, 8.5, 9.5),
      bar(180, 9.5, 9.6, 7.4, 7.6),
    ];
    const outsideSwings = detectSwings(stillOutside, 60, 1, 1);
    expect(detectSweeps(stillOutside, outsideSwings, 60)).toHaveLength(0);
  });

  it('requires a displacement candle and the minimum gap width', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 20; i += 1) bars.push(bar(i * 60, 100, 100.2, 99.9, 100.02));
    bars.push(bar(20 * 60, 100, 100.3, 99.8, 100.1));
    bars.push(bar(21 * 60, 100.1, 101.4, 100.05, 101.2));
    bars.push(bar(22 * 60, 101.2, 101.6, 100.5, 101.4));
    const params = { ...SMC_DEFAULTS, minFvgTicks: 2, tickSize: 0.01, displacementMultiplier: 1.5 };
    expect(isDisplacement(bars, 21, 1.5, 'BULL')).toBe(true);
    const gaps = detectFairValueGaps(bars, 60, params);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].lower).toBe(100.3);
    expect(gaps[0].upper).toBe(100.5);

    const tiny = bars.map((item) => ({ ...item }));
    tiny[22] = bar(22 * 60, 101.2, 101.6, 100.31, 101.4);
    expect(detectFairValueGaps(tiny, 60, params)).toHaveLength(0);
  });

  it('places price in discount below the confirmed dealing range midpoint', () => {
    const bars = [
      bar(0, 10, 11, 9, 10),
      bar(60, 10, 10.2, 8, 9),
      bar(120, 9, 10, 8.5, 9.5),
      bar(180, 9.5, 14, 9, 13),
      bar(240, 13, 13.2, 12, 12.5),
    ];
    const swings = detectSwings(bars, 60, 1, 1);
    const range = dealingRange(swings, bars[4].time + 60);
    expect(range?.mid).toBe(11);
    expect(range && 9 < range.mid).toBe(true);
  });
});
