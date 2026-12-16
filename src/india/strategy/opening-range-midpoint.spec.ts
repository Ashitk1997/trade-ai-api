import { runDay } from '../backtest/simulate';
import { OPENING_RANGE_MIDPOINT as strategy, OPENING_RANGE_PREVIOUS_DAY } from './opening-range-midpoint';
import { findStrategy, settingsProblem } from './strategy.registry';
import { Bar } from './strategy.types';

const bar = (time: string, open: number, high: number, low: number, close: number, day = '2026-06-10'): Bar => (
  { time: Date.parse(`${day}T${time}:00+05:30`) / 1000, open, high, low, close }
);
const at = (time: string) => bar(time, 0, 0, 0, 0).time;
const evaluate = (bars: Bar[], freeFrom = 0) => strategy.evaluate(bars, { slBufferPoints: 0 }, freeFrom);

// Opening range 100 to 120, so the middle is 110.
const RANGE = [bar('09:15', 110, 118, 100, 112), bar('09:20', 112, 120, 108, 110), bar('09:25', 110, 115, 105, 112)];
const UP = bar('09:30', 112, 126, 111, 125);
const DOWN = bar('09:30', 112, 113, 94, 95);

describe('15m Range Retest (50% SL)', () => {
  it('waits at the broken level with the stop in the middle of the range and a 1:2 target', () => {
    expect(evaluate(RANGE)).toBeNull();
    expect(evaluate([...RANGE, UP])).toEqual({ side: 'BUY', entryType: 'LIMIT', entry: 120, stopLoss: 110, target: 140, barTime: at('09:30') });
    expect(evaluate([...RANGE, DOWN])).toEqual({ side: 'SELL', entryType: 'LIMIT', entry: 100, stopLoss: 110, target: 80, barTime: at('09:30') });
    expect(strategy.evaluate([...RANGE, UP], { slBufferPoints: 2 })).toMatchObject({ stopLoss: 108, target: 144 });
  });

  it('needs a close beyond the range and a new breakout for each trade', () => {
    expect(evaluate([...RANGE, bar('09:30', 112, 130, 111, 119)])).toBeNull();
    expect(evaluate([...RANGE, UP, bar('09:35', 125, 130, 121, 128)])).toBeNull();
    expect(evaluate([...RANGE, UP], at('09:35'))).toBeNull();
    expect(evaluate([RANGE[0], RANGE[2], UP])).toBeNull();
  });

  it('enters at the first touch, also when the candle closes back inside the range', () => {
    const candles = [...RANGE, UP, bar('09:35', 125, 127, 118, 119), bar('09:40', 119, 141, 119, 140)];
    const found = runDay(strategy, { slBufferPoints: 0 }, candles, candles, 5, '2026-06-10', 10);
    expect(found).toHaveLength(1);
    expect(found[0].result).toMatchObject({ entry: { spot: 120, bar: { time: at('09:35') } }, exit: { spot: 140 }, reason: 'TARGET' });
  });

  it('with PDH/PDL trades only beyond the range of the day before, with a 1:5 target', () => {
    const days = (high: number, low: number) => [
      bar('09:15', 110, 999, 1, 110, '2026-06-05'), // an older day does not count
      bar('09:15', 110, high, 109, 110, '2026-06-08'), bar('15:25', 110, 111, low, 110, '2026-06-08'), ...RANGE,
    ];
    const check = (bars: Bar[]) => OPENING_RANGE_PREVIOUS_DAY.evaluate(bars, { slBufferPoints: 0 });
    expect(check([...days(119, 90), UP])).toMatchObject({ side: 'BUY', entry: 120, stopLoss: 110, target: 170 });
    expect(check([...days(121, 90), UP])).toBeNull();
    expect(check([...days(130, 101), DOWN])).toMatchObject({ side: 'SELL', entry: 100, stopLoss: 110, target: 50 });
    expect(check([...days(130, 99), DOWN])).toBeNull();
    expect(check([...RANGE, UP])).toBeNull(); // the day before is not known
  });

  it('is in the list, on 5 minutes with any number of lots', () => {
    expect(findStrategy(strategy.id)).toBe(strategy);
    expect(settingsProblem(strategy.id, 5, 1)).toBeNull();
    expect(settingsProblem(strategy.id, 15, 1)).toMatch(/5 min/);
  });
});
