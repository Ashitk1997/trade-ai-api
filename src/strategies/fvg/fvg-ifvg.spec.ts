import { FVG_IFVG as INDIA } from '../../india/strategy/fvg-ifvg';
import { findStrategy, settingsProblem, strategyCode } from '../../india/strategy/strategy.registry';
import { getStrategyDefinition } from '../strategy-catalog';
import { PriceBar } from '../strategy.types';
import { findFvgSignals } from './fvg-entries';
import { evaluateFvgLive, scanFvg } from './fvg-ifvg.strategy';

const M15 = 900;
const START = Date.UTC(2026, 11, 14, 0, 0) / 1000;
type Row = [open: number, high: number, low: number, close: number];

/** 24 small candles around 3999, then `rows`. */
function series(rows: Row[], start = START, period = M15): PriceBar[] {
  const quiet: Row[] = Array.from({ length: 24 }, (_, i) => (i % 2 ? [3999.3, 3999.8, 3998.6, 3998.8] : [3998.8, 3999.7, 3998.5, 3999.3]));
  return [...quiet, ...rows].map(([open, high, low, close], i) => ({ time: start + i * period, open, high, low, close }));
}
const mirror = (bars: PriceBar[]): PriceBar[] => bars.map((bar) => ({
  time: bar.time, open: 8000 - bar.open, high: 8000 - bar.low, low: 8000 - bar.high, close: 8000 - bar.close,
}));
const rules = { periodSec: M15, minWidth: 1, stopBuffer: 0.5, expiryCandles: 30 };

/** Bullish FVG 4000 to 4004. */
const FVG: Row[] = [[3999, 4000, 3998.7, 3999.5], [3999.5, 4010.5, 3999.4, 4010], [4010, 4011, 4004, 4009]];
const PULLBACK: Row = [4003, 4004.2, 4001.5, 4003.5];
const scan = (rows: Row[], params = {}) => scanFvg(series(rows), { enableBreakaway: 1, ...params });

describe('FVG + IFVG', () => {
  it('pullback: buys the bullish close beyond the FVG middle, SL below the FVG, targets 1:1 / 1:2 / 1:3', () => {
    const { trades } = scan([...FVG, PULLBACK]);
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({
      kind: 'PULLBACK', side: 'BUY', entry: 4003.5, stopLoss: 3999.5, tp1: 4007.5, tp2: 4011.5, tp3: 4015.5, exit: 'OPEN',
      zone: { lower: 4000, upper: 4004 },
    });
  });

  it('takes no pullback when that entry is off', () => {
    expect(scan([...FVG, PULLBACK], { enablePullback: 0 }).trades).toEqual([]);
  });

  it('pullback: a wick, a bearish candle or a close below the middle is no entry', () => {
    expect(scan([...FVG, [4004.2, 4004.4, 4001, 4003]]).trades).toEqual([]);
    expect(scan([...FVG, [4001, 4004.2, 4000.5, 4001.8]]).trades).toEqual([]);
  });

  it('sells the mirrored setup', () => {
    const { trades } = scanFvg(mirror(series([...FVG, PULLBACK])), {});
    expect(trades[0]).toMatchObject({ kind: 'PULLBACK', side: 'SELL', entry: 3996.5, stopLoss: 4000.5, tp2: 3988.5 });
  });

  it('closes the whole trade at TP2; a candle with both levels counts as the SL', () => {
    expect(scan([...FVG, PULLBACK, [4003.5, 4012, 4003, 4011]]).trades[0]).toMatchObject({ exit: 'TARGET', exitPrice: 4011.5, points: 8, targetsHit: [true, true, false] });
    expect(scan([...FVG, PULLBACK, [4003.5, 4012, 3999, 4011]]).trades[0]).toMatchObject({ exit: 'STOP_LOSS', points: -4 });
    expect(scan([...FVG, PULLBACK, [4003.5, 4012, 4003, 4011]], { exitTarget: 3 }).trades[0].exit).toBe('OPEN');
  });

  it('SL trail: after TP1 a fall back ends at the entry instead of the SL; TP2 stays the target', () => {
    const back: Row[] = [...FVG, PULLBACK, [4003.5, 4008, 4003.6, 4007], [4007, 4007.2, 3999, 3999.2]];
    expect(scan(back).trades[0]).toMatchObject({ exit: 'STOP_LOSS', exitPrice: 3999.5 });
    expect(scan(back, { slTrail: 1 }).trades[0]).toMatchObject({ entry: 4003.5, exit: 'BREAKEVEN', exitPrice: 4003.5 });
    expect(scan([...FVG, PULLBACK, [4003.5, 4012, 4003.6, 4011]], { slTrail: 1 }).trades[0]).toMatchObject({ exit: 'TARGET', exitPrice: 4011.5 });
  });

  it('keeps an SL under 10 points and moves a wider one to 10, never beyond, whatever is typed', () => {
    const wide: Row[] = [[3999, 4000, 3998.7, 3999.5], [3999.5, 4031, 3999.4, 4030], [4030, 4032, 4020, 4029], [4014, 4021, 4012, 4018]];
    for (const stopLossPoints of [undefined, 10, 50]) {
      expect(scan(wide, { stopLossPoints }).trades[0]).toMatchObject({ entry: 4018, stopLoss: 4008, tp1: 4028, tp2: 4038, tp3: 4048 });
    }
    expect(scan(wide, { stopLossPoints: 6 }).trades[0].stopLoss).toBe(4012);
  });

  describe('breakaway', () => {
    // A swing high at 4006 that the FVG candle breaks, then three candles between 4007 and 4013.
    const lead: Row[] = [[3999, 4006, 3998.9, 3999.4], [3999.4, 3999.9, 3998.9, 3999], [3999, 3999.8, 3998.8, 3999.2], [3999.2, 3999.9, 3998.9, 3999]];
    const held: Row[] = [[4009, 4012, 4008, 4011], [4011, 4013, 4009, 4010], [4010, 4012, 4007, 4011]];

    it('waits for the break of the three candles, SL beyond them', () => {
      const { trades, pending } = scan([...lead, ...FVG, ...held]);
      expect(trades).toEqual([]);
      expect(pending).toMatchObject({ entry: 4013, stopLoss: 4006.5, tp1: 4019.5, tp2: 4026, tp3: 4032.5, signal: { kind: 'BREAKAWAY', side: 'BUY' } });
      expect(scan([...lead, ...FVG, ...held, [4011, 4014, 4010, 4013.5]]).trades[0]).toMatchObject({ kind: 'BREAKAWAY', entry: 4013, exit: 'OPEN' });
    });

    it('is off unless it is switched on', () => {
      const rows = [...lead, ...FVG, ...held, [4011, 4014, 4010, 4013.5] as Row];
      expect(scanFvg(series(rows), {})).toEqual({ trades: [], pending: undefined });
      expect(scan(rows, { enableBreakaway: 0 }).trades).toEqual([]);
      expect(getStrategyDefinition('FVG_IFVG')!.defaults).toMatchObject({ enablePullback: 1, enableBreakaway: 0, enableIfvg: 1 });
    });

    it('needs a broken swing and three candles outside the FVG, and ends when the SL comes first', () => {
      expect(scan([...FVG, ...held])).toEqual({ trades: [], pending: undefined });
      expect(scan([...lead, ...FVG, held[0], [4011, 4013, 4003.9, 4010], held[2]]).pending).toBeUndefined();
      expect(scan([...lead, ...FVG, ...held, [4011, 4012, 4006, 4007]])).toEqual({ trades: [], pending: undefined });
    });

    it('live: HOLD with the waiting level, then BUY on the break, not when the price ran past TP1', () => {
      const closed = series([...lead, ...FVG, ...held]);
      const next = closed[closed.length - 1].time + M15;
      const at = (price: number, high = price) => evaluateFvgLive({
        symbol: 'XAUUSD', params: { enableBreakaway: 1 }, bid: price, nowSec: next + 60, bars: [...closed, { time: next, open: 4011, high, low: 4010, close: price }],
      });
      expect(at(4012)).toMatchObject({ signal: 'HOLD', pending: { side: 'BUY', entry: 4013, stopLoss: 4006.5, takeProfit2: 4026 }, messageTarget3: 4032.5 });
      expect(at(4013.2)).toMatchObject({ signal: 'BUY', entryPrice: 4013, stopLoss: 4006.5, takeProfit1: 4019.5, takeProfit3: 4026 });
      expect(at(4013.2).alertKey).toBe(at(4012).pending!.key);
      expect(at(4020).signal).toBe('HOLD');
      expect(at(4014, 4026.5).signal).toBe('HOLD');
    });
  });

  it('IFVG: after a close through a bearish FVG its retest is bought', () => {
    // Bearish FVG 4006 to 4010 (mirror of a bullish 3990 to 3994).
    const down: PriceBar[] = mirror(series([...FVG])).map((bar) => ({ ...bar, open: bar.open + 10, high: bar.high + 10, low: bar.low + 10, close: bar.close + 10 }));
    const add = (rows: Row[]) => [...down, ...rows.map(([open, high, low, close], i) => ({ time: down[down.length - 1].time + (i + 1) * M15, open, high, low, close }))];
    const through: Row = [4001, 4012.5, 4000.8, 4012];
    const retest: Row = [4009, 4010.8, 4008.5, 4010.5];
    const { trades } = scanFvg(add([through, retest]), {});
    expect(trades.at(-1)).toMatchObject({ kind: 'IFVG', side: 'BUY', entry: 4010.5, stopLoss: 4005.5, tp1: 4015.5, tp2: 4020.5, tp3: 4025.5 });
    expect(scanFvg(add([through, retest]), { enableIfvg: 0 }).trades.some((one) => one.kind === 'IFVG')).toBe(false);
    // Only a wick through the FVG does not turn it, and a close back below it ends it.
    expect(scanFvg(add([[4001, 4012.5, 4000.8, 4009], retest]), {}).trades.some((one) => one.kind === 'IFVG')).toBe(false);
    expect(scanFvg(add([through, [4011, 4011.5, 4004, 4005], retest]), {}).trades.some((one) => one.kind === 'IFVG' && one.side === 'BUY')).toBe(false);
  });

  it('live: BUY only on the candle after the setup, with the scan\'s levels', () => {
    const closed = series([...FVG, PULLBACK]);
    const next = closed[closed.length - 1].time + M15;
    const live = (bars: PriceBar[], nowSec: number) => evaluateFvgLive({ symbol: 'XAUUSD', params: {}, bars, bid: 4003.6, nowSec });
    expect(live(closed, next + 5)).toMatchObject({ signal: 'BUY', entryPrice: 4003.5, stopLoss: 3999.5, takeProfit: 4011.5, takeProfit3: 4011.5, messageTarget3: 4015.5 });
    expect(live(closed, next - 5).signal).toBe('HOLD');
    expect(live([...closed, { time: next, open: 4003.5, high: 4005, low: 4003, close: 4004 }], next + M15 + 5).signal).toBe('HOLD');
  });

  it('a signal never changes when later candles arrive', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let price = 4000;
    const bars: PriceBar[] = Array.from({ length: 700 }, (_, i) => {
      const open = price;
      price += (random() - 0.5) * (random() < 0.15 ? 24 : 5);
      return { time: START + i * M15, open, close: price, high: Math.max(open, price) + random(), low: Math.min(open, price) - random() };
    });
    const all = findFvgSignals(bars, rules);
    expect(new Set(all.map((one) => one.kind))).toEqual(new Set(['PULLBACK', 'BREAKAWAY', 'IFVG']));
    for (let end = 60; end <= bars.length; end += 20) {
      expect(findFvgSignals(bars.slice(0, end), rules)).toEqual(all.filter((one) => one.index < end));
    }
  });
});

describe('India FVG + IFVG', () => {
  const day = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00+05:30`) / 1000;
  const evaluate = (bars: PriceBar[]) => INDIA.evaluate(bars, { slBufferPoints: 2 });
  // Yesterday quiet; today starts with the FVG.
  const yesterday = series([], day('2026-12-14', '13:00'), 300);
  const today = (rows: Row[]) => rows.map(([open, high, low, close], i) => ({ time: day('2026-12-15', '09:15') + i * 300, open, high, low, close }));

  it('is registered', () => {
    expect(findStrategy('FVG_IFVG')).toBe(INDIA);
    expect(strategyCode('FVG_IFVG')).toBe('FVG');
  });

  it('enters at the close of the pullback candle with a 1:2 target, and only on that candle', () => {
    const bars = [...yesterday, ...today([...FVG, PULLBACK])];
    expect(evaluate(bars)).toEqual({
      side: 'BUY', entryType: 'MARKET', entry: 4003.5, stopLoss: 3998, target: 4014.5, barTime: bars[bars.length - 1].time,
    });
    expect(evaluate([...bars, ...today([...FVG, PULLBACK, [4003.5, 4005, 4003, 4004]]).slice(-1)])).toBeNull();
  });

  it('takes only the entries that are on, and one must stay on', () => {
    const bars = [...yesterday, ...today([...FVG, PULLBACK])];
    expect(INDIA.evaluate(bars, { slBufferPoints: 2, enablePullback: false })).toBeNull();
    expect(INDIA.evaluate(bars, { slBufferPoints: 2, enableBreakaway: false, enableIfvg: false })).not.toBeNull();
    const problem = (options: object, id = 'FVG_IFVG') => settingsProblem(id, 5, 1, options);
    expect(problem({ enableBreakaway: false })).toBeNull();
    expect(problem({ enablePullback: false, enableBreakaway: false, enableIfvg: false })).toMatch(/at least one/);
    expect(problem({ tradeSide: 'BUY' })).toMatch(/has no side/);
    expect(problem({ enableIfvg: false }, 'EMA_PULLBACK')).toMatch(/no FVG entries/);
  });

  it('never uses an FVG made by the overnight gap', () => {
    const gap = [...yesterday, ...today([[4010, 4011, 4004, 4009], PULLBACK])];
    expect(evaluate(gap)).toBeNull();
  });
});
