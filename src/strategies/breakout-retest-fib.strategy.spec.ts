import {
  scanBreakoutRetestFibSetups,
  simulateBreakoutRetestFibTrades,
  structureLevelsForBreakout,
} from './breakout-retest-fib.strategy';
import { PriceBar } from './strategy.types';

function bar(time: number, o: number, h: number, l: number, c: number): PriceBar {
  return { time, open: o, high: h, low: l, close: c };
}

describe('breakout-retest-fib.strategy', () => {
  it('enters BUY after upside breakout and bullish retest with fib targets and 10pt SL', () => {
    const rangeBars: PriceBar[] = [];
    const t0 = 1_700_000_000;
    for (let i = 0; i < 22; i += 1) {
      rangeBars.push(bar(t0 + i * 900, 2000, 2001.5, 1999.5, 2000.5));
    }
    const breakout = bar(t0 + 22 * 900, 2000.5, 2003, 2000.2, 2002.8);
    const retest = bar(t0 + 23 * 900, 2001.6, 2002.6, 2001.4, 2002.3);
    const entry = bar(t0 + 24 * 900, 2002.2, 2004, 2002, 2003.5);
    const bars = [...rangeBars, breakout, retest, entry];

    const params = {
      rangeLookback: 20,
      stopLossPoints: 10,
      retestWindow: 5,
      zoneAtr: 0.1,
      fibTp1Level: 0.382,
      fibTp2Level: 0.618,
      fibTp3Level: 1,
    };
    const setups = scanBreakoutRetestFibSetups(bars, params, 'XAUUSD');
    expect(setups.length).toBeGreaterThanOrEqual(1);
    const buy = setups.find((s) => s.side === 'BUY');
    expect(buy).toBeDefined();
    expect(buy!.entryTime).toBe(entry.time);
    expect(buy!.entryPrice - buy!.stopLoss).toBeCloseTo(10, 1);
    expect(buy!.takeProfit1).toBeGreaterThan(buy!.entryPrice);
    expect(buy!.takeProfit2).toBeGreaterThan(buy!.takeProfit1);
    expect(buy!.takeProfit3).toBeGreaterThan(buy!.takeProfit2);

    const trades = simulateBreakoutRetestFibTrades(bars, setups, 'tp1');
    expect(trades[0].side).toBe('BUY');
  });

  it('uses up to three resistances above breakout for BUY targets (Fib to last resistance)', () => {
    const t0 = 1_700_000_000;
    const bars: PriceBar[] = [];
    for (let i = 0; i < 22; i += 1) {
      bars.push(bar(t0 + i * 900, 2000, 2001.5, 1999.5, 2000.5));
    }
    const breakout = bar(t0 + 22 * 900, 2000.5, 2003, 2000.2, 2002.8);
    const markR1 = bar(t0 + 23 * 900, 2002.5, 2004.2, 2002, 2002.4);
    const markR2 = bar(t0 + 24 * 900, 2002.4, 2006.2, 2002.1, 2002.5);
    const retest = bar(t0 + 25 * 900, 2001.6, 2002.6, 2001.4, 2002.3);
    const entry = bar(t0 + 26 * 900, 2002.2, 2004, 2002, 2003.5);
    bars.push(breakout, markR1, markR2, retest, entry);

    const levels = structureLevelsForBreakout(bars, 22, 25, 'BUY', 2001.5, 'XAUUSD', 0.15, 1);
    expect(levels.length).toBeGreaterThanOrEqual(2);
    expect(levels.at(-1)).toBeGreaterThanOrEqual(2004);

    const setups = scanBreakoutRetestFibSetups(
      bars,
      { rangeLookback: 20, stopLossPoints: 10, retestWindow: 8, zoneAtr: 0.1, fibPivotBars: 1 },
      'XAUUSD',
    );
    const buy = setups.find((s) => s.side === 'BUY');
    expect(buy).toBeDefined();
    expect(buy!.takeProfit3).toBeGreaterThanOrEqual(buy!.takeProfit2);
    expect(buy!.swingHigh).toBeGreaterThanOrEqual(buy!.takeProfit2);
    expect(buy!.reason).toMatch(/resistances/i);
  });

  it('enters SELL after downside breakout and bearish retest', () => {
    const rangeBars: PriceBar[] = [];
    const t0 = 1_700_100_000;
    for (let i = 0; i < 22; i += 1) {
      rangeBars.push(bar(t0 + i * 900, 2000, 2001.5, 1999.5, 2000));
    }
    const breakout = bar(t0 + 22 * 900, 1999.8, 2000, 1997.2, 1997.5);
    const retest = bar(t0 + 23 * 900, 1999.4, 1999.5, 1997.5, 1997.8);
    const entry = bar(t0 + 24 * 900, 1998.1, 1998.2, 1996, 1996.5);
    const bars = [...rangeBars, breakout, retest, entry];

    const setups = scanBreakoutRetestFibSetups(
      bars,
      { rangeLookback: 20, stopLossPoints: 10, retestWindow: 5, zoneAtr: 0.1 },
      'XAUUSD',
    );
    expect(setups.some((s) => s.side === 'SELL')).toBe(true);
    const sell = setups.find((s) => s.side === 'SELL');
    expect(sell!.reason).toMatch(/supports/i);
  });
});
