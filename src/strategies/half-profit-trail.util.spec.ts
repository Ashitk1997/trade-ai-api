import { PriceBar } from './strategy.types';
import {
  halfProfitTrailStopLevel,
  simulateHalfProfitTrail,
  tightenStopLossFromHalfTrail,
} from './half-profit-trail.util';

describe('half-profit-trail.util', () => {
  it('places buy trail at half of peak extension', () => {
    expect(halfProfitTrailStopLevel('BUY', 4100, 4120)).toBeCloseTo(4110, 2);
    const stop = tightenStopLossFromHalfTrail({
      side: 'BUY',
      entry: 4100,
      currentStop: 4090,
      peakFavorable: 4120,
      symbol: 'XAUUSD',
    });
    expect(stop).toBeCloseTo(4110, 2);
  });

  it('uses custom peak lock percent', () => {
    expect(halfProfitTrailStopLevel('BUY', 4100, 4120, 70)).toBeCloseTo(4114, 2);
  });

  it('stops out on 50% retrace in backtest bars', () => {
    const entry = 4100;
    const bars: PriceBar[] = [
      { time: 100, open: entry, high: entry, low: entry, close: entry },
      { time: 200, open: entry, high: entry, low: entry, close: entry },
      { time: 300, open: entry, high: 4125, low: 4095, close: 4120 },
      { time: 400, open: 4120, high: 4122, low: 4108, close: 4110 },
    ];
    const outcome = simulateHalfProfitTrail(
      {
        side: 'BUY',
        entryPrice: entry,
        stopLoss: 4090,
        takeProfit1: 4110,
        takeProfit2: 4120,
        takeProfit3: 4130,
        time: 100,
      },
      bars,
      { symbol: 'XAUUSD' },
    );
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.exitPrice).toBeGreaterThan(entry);
    expect(outcome.exitPrice).toBeCloseTo(4112.5, 1);
  });
});