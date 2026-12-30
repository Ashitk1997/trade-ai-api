import { runCandlestickStrategyBacktest } from '../candlestick-strategies/candlestick-backtest.engine';
import { scanGoldEma } from './gold-ema.strategy';
import { scanIchimoku } from './ichimoku-cloud.strategy';
import { simulateSlTrail, slTrailOn, slTrailPoints, slTrailRiskStep, slTrailShare, slTrailStep } from './sl-trail';
import type { PriceBar } from './strategy.types';

const bar = (i: number, open: number, high: number, low: number, close: number): PriceBar => ({ time: 1_767_600_000 + i * 900, open, high, low, close });
const setup = { side: 'BUY' as const, entry: 4000, stopLoss: 3990, tp1: 4010, tp2: 4020, tp3: 4030, time: bar(0, 0, 0, 0, 0).time };
const follow = (rows: PriceBar[], target: 'TP1' | 'TP2' | 'TP3' = 'TP2') => simulateSlTrail(setup, rows, { target, symbol: 'XAUUSD' });

describe('SL trail rule', () => {
  it('is off unless switched on', () => {
    expect([undefined, {}, { slTrail: 0 }, { slTrail: 1 }].map((params) => slTrailOn(params))).toEqual([false, false, false, true]);
  });

  it('halves the lot when it can be halved', () => {
    expect([0.01, 0.02, 0.1, 1].map(slTrailShare)).toEqual([0, 0.5, 0.5, 0.5]);
    expect(slTrailShare(0.03)).toBeCloseTo(2 / 3);
    expect(slTrailPoints(10, 20, 0.02)).toBe(15);
    expect(slTrailPoints(10, 0, 0.01)).toBe(0);
  });

  it('steps at TP1, or halfway when TP1 is the exit, or at 1R without a target', () => {
    expect(slTrailStep('XAUUSD', 4000, 4010, 4030)).toBe(4010);
    expect(slTrailStep('XAUUSD', 4000, 4010, 4010)).toBe(4005);
    expect(slTrailStep('XAUUSD', 4000, 3990, 3990)).toBe(3995);
    expect(slTrailRiskStep(4000, 3990)).toBe(4010);
    expect(slTrailRiskStep(4000, 4010)).toBe(3990);
  });

  it('follows a trade to the target, the entry or the SL', () => {
    const up = bar(1, 4000, 4011, 3999, 4009);
    expect(follow([up, bar(2, 4009, 4021, 4008, 4020)])).toMatchObject({ exit: 'TARGET_2', exitPrice: 4020, stepPrice: 4010 });
    expect(follow([up, bar(2, 4009, 4012, 3998, 3999)])).toMatchObject({ exit: 'BREAKEVEN', exitPrice: 4000, stepPrice: 4010, tp1Hit: true, tp2Hit: false });
    expect(follow([up])).toMatchObject({ exit: 'OPEN', stepPrice: 4010 });
    // One candle: SL and step = the SL; step and target = the target; step, then a close back under the entry = the entry.
    expect(follow([bar(1, 4000, 4011, 3989, 4005)])).toMatchObject({ exit: 'STOP_LOSS', exitPrice: 3990 });
    expect(follow([bar(1, 4000, 4021, 3999, 4015)])).toMatchObject({ exit: 'TARGET_2' });
    expect(follow([bar(1, 4000, 4011, 3995, 3999)])).toMatchObject({ exit: 'BREAKEVEN', exitPrice: 4000 });
    expect(follow([bar(1, 4000, 4006, 3999, 4004), bar(2, 4004, 4005, 3999, 4000)], 'TP1')).toMatchObject({ exit: 'BREAKEVEN', stepPrice: 4005 });
  });
});

describe('SL trail in the strategies with their own exits', () => {
  const T0 = Date.parse('2026-01-05T00:00:00Z') / 1000;
  const steps = (from: number, count: number, step: number) => Array.from({ length: count }, (_, i) => from + (i + 1) * step);
  const path = (closes: number[]): PriceBar[] => closes.map((close, i) => {
    const open = closes[i - 1] ?? close;
    return { time: T0 + i * 900, open, high: Math.max(open, close) + 0.5, low: Math.min(open, close) - 0.5, close };
  });

  it('Ichimoku and Gold 40/75 EMA: half at 1R, the same entries', () => {
    const ichimoku = path([...steps(300, 100, -1), ...steps(200, 80, 2), ...steps(360, 60, -2)]);
    const gold = path([...steps(4000, 260, -0.5), ...steps(3870, 200, 1), ...steps(4070, 150, -1)]);
    const pairs = [
      [scanIchimoku(ichimoku, {}).trades, scanIchimoku(ichimoku, { slTrail: 1 }).trades],
      [scanGoldEma(gold, {}).trades, scanGoldEma(gold, { slTrail: 1 }).trades],
    ];
    for (const [off, on] of pairs) {
      const [plain, trailed] = [off, on].map((rows) => rows.find((trade) => trade.side === 'BUY')!);
      expect(trailed).toMatchObject({ time: plain.time, entry: plain.entry, stopLoss: plain.stopLoss, exitReason: plain.exitReason });
      expect(off.some((trade) => trade.exitReason === 'BREAK_EVEN')).toBe(false);
      expect(off.every((trade) => trade.parts === undefined)).toBe(true);
      expect(on.some((trade) => trade.parts !== undefined)).toBe(true);
    }
  });

  it('candlestick backtest: 0.02 keeps half of the way, 0.01 is held whole; off is unchanged', () => {
    let seed = 11;
    const random = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
    let price = 4000;
    const bars = Array.from({ length: 6000 }, (_, i) => {
      const open = price;
      price = open + (random() - 0.5) * 8;
      return { time: T0 + i * 900, open, high: Math.max(open, price) + random() * 2, low: Math.min(open, price) - random() * 2, close: price };
    });
    const run = (lots: number, slTrail?: boolean) => runCandlestickStrategyBacktest('BULLISH_ENGULFING', 'XAUUSD', bars, undefined, 0, { lots, slTrail }).trades;
    const [off, two, one] = [run(0.02), run(0.02, true), run(0.01, true)];
    expect(off.length).toBeGreaterThan(10);
    expect(two.map((trade) => trade.entryTime)).toEqual(off.map((trade) => trade.entryTime));
    expect(off.some((trade) => trade.outcome === 'BREAKEVEN')).toBe(false);
    const even = two.findIndex((trade) => trade.outcome === 'BREAKEVEN');
    expect(even).toBeGreaterThanOrEqual(0);
    expect(two[even].grossPoints).toBeCloseTo((two[even].takeProfit - two[even].entryPrice) / 4, 1);
    expect(one[even].grossPoints).toBeCloseTo(0, 6);
    const won = two.findIndex((trade) => trade.outcome === 'TP_HIT');
    expect(two[won].grossPoints).toBeCloseTo(((two[won].takeProfit - two[won].entryPrice) * 3) / 4, 1);
    expect(one[won].grossPoints).toBeCloseTo(one[won].takeProfit - one[won].entryPrice, 6);
  });
});
