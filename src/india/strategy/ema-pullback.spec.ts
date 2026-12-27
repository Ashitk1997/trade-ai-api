import { runDay } from '../backtest/simulate';
import { EMA_PULLBACK as strategy } from './ema-pullback';
import { findStrategy, settingsProblem, strategyCode } from './strategy.registry';
import { Bar } from './strategy.types';

const DAYS = ['01', '02', '03', '04', '05', '08', '09', '10'].map((day) => `2026-06-${day}`);
const TODAY = DAYS[DAYS.length - 1];
const time = (day: string, candle: number) => Date.parse(`${day}T09:15:00+05:30`) / 1000 + candle * 300;

/** Seven days and 20 candles of today, each candle one point higher; the last close is 1000. */
function rising(days = DAYS): Bar[] {
  const out: Bar[] = [];
  for (const day of days) for (let i = 0; i < (day === TODAY ? 20 : 75); i += 1) out.push({ time: time(day, i), open: 0, high: 0, low: 0, close: 0 });
  return out.map((bar, i) => {
    const close = 1000 - (out.length - 1 - i);
    return { ...bar, open: close - 1, high: close + 0.5, low: close - 1.5, close };
  });
}
const next = (candle: number, open: number, high: number, low: number, close: number): Bar => ({ time: time(TODAY, candle), open, high, low, close });
/** A long lower wick down to EMA 9 (about 996). */
const PIN = next(20, 999.4, 999.8, 995, 999.6);
/** The same prices upside down: a falling trend. */
const mirror = (bars: Bar[]): Bar[] => bars.map(({ time: at, open, high, low, close }) => (
  { time: at, open: 2000 - open, high: 2000 - low, low: 2000 - high, close: 2000 - close }
));
const evaluate = (bars: Bar[], slBufferPoints = 0, freeFrom = 0) => strategy.evaluate(bars, { slBufferPoints }, freeFrom);

describe('9/15 EMA Pullback', () => {
  it('buys the break of a rejection candle at EMA 9, with the stop below it and a 1:3 target', () => {
    expect(evaluate([...rising(), PIN])).toEqual({
      side: 'BUY', entryType: 'STOP', entry: 999.8, stopLoss: 995, target: 1014.2, barTime: PIN.time,
    });
    expect(evaluate([...rising(), PIN], 1)).toMatchObject({ stopLoss: 994, target: 1017.2 });
  });

  it('sells the mirrored setup in a falling trend', () => {
    expect(evaluate(mirror([...rising(), PIN]))).toMatchObject({ side: 'SELL', entry: 1000.2, stopLoss: 1005, target: 985.8 });
  });

  it('takes an engulfing candle too', () => {
    const red = next(20, 1000, 1000.2, 996, 996.5);
    expect(evaluate([...rising(), red])).toBeNull();
    expect(evaluate([...rising(), red, next(21, 996.4, 1000.6, 995.5, 1000.5)])).toMatchObject({ side: 'BUY', entry: 1000.6, stopLoss: 995.5 });
  });

  it('needs the touch of EMA 9, a rejection candle and a close beyond EMA 15', () => {
    expect(evaluate([...rising(), next(20, 999.8, 1000, 998, 999.9)])).toBeNull(); // above EMA 9
    expect(evaluate([...rising(), next(20, 999, 999.5, 995, 996)])).toBeNull(); // no rejection
    expect(evaluate([...rising(), next(20, 990, 990.2, 984, 990.1)])).toBeNull(); // closed below EMA 15
  });

  it('needs rising EMAs', () => {
    const flat = rising().map((bar, i) => ({ ...bar, open: 1000, high: 1003, low: 997, close: i % 2 ? 1000.2 : 1000 }));
    expect(evaluate([...flat, next(20, 1001, 1001.2, 996, 1001.1)])).toBeNull();
  });

  it('needs the 15-minute and 1-hour trend, and enough candles to know them', () => {
    // Today rises like before, but after a long fall that the 1-hour EMAs still show.
    const bars = rising();
    const start = bars.findIndex((bar) => bar.time === time(TODAY, 0));
    const after = bars.map((bar, i) => {
      const lift = i < start ? (start - i) * 3 : 0;
      return { ...bar, open: bar.open + lift, high: bar.high + lift, low: bar.low + lift, close: bar.close + lift };
    });
    expect(evaluate([...after, PIN])).toBeNull();
    expect(evaluate([...rising(DAYS.slice(-3)), PIN])).toBeNull();
  });

  it('ignores a candle that closed before the last trade ended', () => {
    expect(evaluate([...rising(), PIN], 0, PIN.time + 300)).toBeNull();
    expect(evaluate([...rising(), PIN], 0, PIN.time + 299)).not.toBeNull();
  });

  it('runs in the backtest to its target', () => {
    const candles = [...rising(), PIN, next(21, 999.6, 1003, 999, 1002), next(22, 1002, 1015, 1001, 1014)];
    const today = candles.filter((bar) => bar.time >= time(TODAY, 0));
    const found = runDay(strategy, { slBufferPoints: 0 }, candles, today, 5, TODAY, 30);
    expect(found[0]).toMatchObject({ setup: { barTime: PIN.time }, result: { entry: { spot: 999.8 }, exit: { spot: 1014.2 }, reason: 'TARGET' } });
  });

  it('is in the list, on 5 minutes only and for paper trading', () => {
    expect(findStrategy('EMA_PULLBACK')).toBe(strategy);
    expect(strategyCode(strategy.id)).toBe('EMA');
    expect(strategy.paperOnly).toBe(true);
    expect(settingsProblem(strategy.id, 5, 1)).toBeNull();
    expect(settingsProblem(strategy.id, 15, 1)).toMatch(/5 min/);
  });
});
