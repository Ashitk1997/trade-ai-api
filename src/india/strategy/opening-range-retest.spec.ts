import { runDay } from '../backtest/simulate';
import { OPENING_RANGE_RETEST as strategy } from './opening-range-retest';
import { settingsProblem } from './strategy.registry';
import { Bar } from './strategy.types';

const DAY = '2026-06-10';
const at = (time: string) => Date.parse(`${DAY}T${time}:00+05:30`) / 1000;
const bar = (time: string, open: number, high: number, low: number, close: number): Bar => ({ time: at(time), open, high, low, close });

// Opening range 100 to 120.
const RANGE = [bar('09:15', 110, 118, 100, 112), bar('09:20', 112, 120, 108, 110), bar('09:25', 110, 115, 105, 112)];
const BREAKOUT = bar('09:30', 112, 126, 111, 125);
const RETEST = bar('09:35', 125, 127, 118, 123);
const evaluate = (bars: Bar[], freeFrom = 0) => strategy.evaluate(bars, { slBufferPoints: 0.1 }, freeFrom);

describe('Opening Range Retest', () => {
  it('buys at the range high after a breakout and a retest, with the stop below the swing low since the breakout', () => {
    expect(evaluate([...RANGE, BREAKOUT])).toBeNull();
    expect(evaluate([...RANGE, BREAKOUT, RETEST])).toEqual({
      side: 'BUY', entryType: 'LIMIT', entry: 120, stopLoss: 110.9, target1: 129.1, target: 138.2, barTime: at('09:35'),
    });
  });

  it('sells at the range low the same way', () => {
    const bars = [...RANGE, bar('09:30', 112, 113, 94, 95), bar('09:35', 95, 98, 92, 93), bar('09:40', 93, 101, 92, 96)];
    expect(evaluate(bars.slice(0, 5))).toBeNull(); // has not touched the low again
    expect(evaluate(bars)).toMatchObject({ side: 'SELL', entry: 100, stopLoss: 113.1, target1: 86.9, target: 73.8 });
  });

  it('waits for a close back above the level, and keeps the lowest low', () => {
    const failed = bar('09:35', 125, 125, 104, 115);
    expect(evaluate([...RANGE, BREAKOUT, failed])).toBeNull();
    expect(evaluate([...RANGE, BREAKOUT, failed, bar('09:40', 115, 124, 114, 122)])).toMatchObject({ side: 'BUY', stopLoss: 103.9 });
  });

  it('needs a candle that closes beyond the range, not a wick', () => {
    expect(evaluate([...RANGE, bar('09:30', 112, 130, 111, 119), bar('09:35', 119, 122, 118, 120)])).toBeNull();
  });

  it('needs a new breakout after each trade and does not repeat an old signal', () => {
    const later = [...RANGE, BREAKOUT, RETEST, bar('09:40', 123, 130, 119, 128)];
    expect(evaluate(later)).toBeNull();
    const again = [...later, bar('09:45', 128, 128, 115, 116), bar('09:50', 116, 125, 116, 124), bar('09:55', 124, 126, 119, 125)];
    expect(evaluate(again)).toMatchObject({ side: 'BUY', stopLoss: 115.9, barTime: at('09:55') });
    // The last trade was open until 09:56, so the breakout of 09:50 was not followed.
    expect(evaluate(again, at('09:56'))).toBeNull();
  });

  it('does not trade on a day with a missing opening candle', () => {
    expect(evaluate([RANGE[0], RANGE[2], BREAKOUT, RETEST])).toBeNull();
  });

  it('takes one trade at a time in a backtest', () => {
    const candles = [
      ...RANGE, BREAKOUT, RETEST, bar('09:40', 123, 124, 119, 122), // entry 120
      bar('09:45', 122, 122, 115, 116), bar('09:50', 116, 125, 116, 124), bar('09:55', 124, 126, 119, 125), // a second retest, ignored
      bar('10:00', 125, 126, 105, 106), // stop 110.9
      bar('10:05', 106, 125, 106, 124), bar('10:10', 124, 125, 119, 123), // new breakout and retest
    ];
    const minutes = [...candles, bar('15:15', 121, 121, 121, 121)];
    const found = runDay(strategy, { slBufferPoints: 0.1 }, candles, minutes, 5, DAY, 10);
    expect(found.map(({ setup, result }) => [setup.barTime, result && result !== 'NO_DATA' ? result.reason : result])).toEqual([
      [at('09:35'), 'STOP_LOSS'], [at('10:10'), null],
    ]);
  });

  it('runs only on 5 minutes with an even number of lots', () => {
    expect(settingsProblem(strategy.id, 5, 2)).toBeNull();
    expect(settingsProblem(strategy.id, 15, 2)).toMatch(/5 min/);
    expect(settingsProblem(strategy.id, 5, 3)).toMatch(/2, 4, 6/);
    expect(settingsProblem('HAMMER', 15, 1)).toBeNull();
  });
});
