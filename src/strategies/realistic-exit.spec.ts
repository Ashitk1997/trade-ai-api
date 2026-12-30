import { realisticExit, realisticSummary, seriesFor, type RealisticTrade } from './realistic-exit';
import type { PriceBar } from './strategy.types';

const bar = (time: number, open: number, high: number, low: number, close: number): PriceBar => ({ time, open, high, low, close });
const trade = (over: Partial<RealisticTrade> = {}): RealisticTrade => ({
  symbol: 'XAUUSD', side: 'BUY', entry: 100, stopLoss: 90, start: 0, target: 105, tp1: 105, trail: 'PEAK', trailFrom: 0, lots: 0.01, ...over,
});

describe('realisticExit', () => {
  it('never earns more than the target', () => {
    expect(realisticExit(trade(), [bar(0, 100, 130, 99, 128)])).toMatchObject({ exit: 'TARGET', exitPrice: 105, points: 5 });
  });

  it('counts an SL hit in the entry candle, also when the candle ends in profit', () => {
    expect(realisticExit(trade({ target: undefined }), [bar(0, 100, 130, 89, 128)])).toMatchObject({ exit: 'STOP_LOSS', exitPrice: 90, points: -10 });
  });

  it('does not use the high of a candle for its own low', () => {
    const bars = [bar(0, 100, 104, 95, 103), bar(60, 103, 103, 101, 101.5)];
    // The first candle lifts the SL to 102, which the second one hits.
    expect(realisticExit(trade({ target: undefined }), bars)).toMatchObject({ exitPrice: 102, exitTime: 60, points: 2 });
  });

  it('moves the SL only after the candle of the setup', () => {
    const bars = [bar(0, 100, 104, 99, 101), bar(60, 101, 101, 89, 90)];
    expect(realisticExit(trade({ target: undefined, trailFrom: 60 }), bars)).toMatchObject({ points: -10 });
  });

  it('fills at the open of a candle that opens beyond the SL', () => {
    expect(realisticExit(trade({ trail: 'NONE' }), [bar(0, 100, 101, 99, 100), bar(60, 85, 86, 84, 85)])).toMatchObject({ exitPrice: 85, points: -15 });
  });

  it('begins inside the candle when the entry price is touched', () => {
    const bars = [bar(0, 95, 96, 89, 95), bar(60, 95, 101, 95, 100.5), bar(120, 100.5, 106, 100, 105)];
    expect(realisticExit(trade({ touchUntil: 900, trail: 'NONE' }), bars)).toMatchObject({ exit: 'TARGET', points: 5 });
  });

  it('SL trail: half at TP1 and the rest at the entry; 0.01 lot is held whole', () => {
    const bars = [bar(0, 100, 106, 99.5, 105), bar(60, 105, 105, 99, 100)];
    const step = trade({ trail: 'STEP', target: 110 });
    expect(realisticExit({ ...step, lots: 0.02 }, bars)).toMatchObject({ exit: 'BREAKEVEN', points: 2.5 });
    expect(realisticExit(step, bars)).toMatchObject({ exit: 'BREAKEVEN', points: 0 });
  });

  it('works the same for a SELL and leaves a running trade open', () => {
    expect(realisticExit(trade({ side: 'SELL', stopLoss: 110, target: 95 }), [bar(0, 100, 101, 94, 96)])).toMatchObject({ points: 5 });
    expect(realisticExit(trade({ trail: 'NONE' }), [bar(0, 100, 102, 99, 101)])).toMatchObject({ exit: 'OPEN' });
  });

  it('takes the smallest candles that cover the start', () => {
    const [m1, m5, own] = [[bar(600, 1, 1, 1, 1)], [bar(0, 1, 1, 1, 1), bar(900, 1, 1, 1, 1)], [bar(0, 2, 2, 2, 2)]];
    const finer = [{ periodSec: 300, bars: m5 }, { periodSec: 60, bars: m1 }];
    expect(seriesFor(600, finer, own)).toBe(m1);
    expect(seriesFor(300, finer, own)).toBe(m5);
    expect(seriesFor(300, [], own)).toBe(own);
  });

  it('adds up the trades', () => {
    const row = (netPoints: number) => ({ netPoints, pnlUsd: netPoints, pnlInr: 0 });
    expect(realisticSummary([row(4), row(-6), row(1)])).toMatchObject({ trades: 3, wins: 2, winRate: 66.67, profitFactor: 0.83, netPoints: -1, maxDrawdownUsd: 6 });
  });
});
