import { followSetup, groupMinutes, runDay } from '../backtest/simulate';
import { readPartExits } from '../engine/part-exits';
import { decideExit, decideWaiting } from '../engine/rules';
import { istClock, lastClosedBarStart } from '../market/session';
import { ICHIMOKU_CLOUD, ichimokuCloud } from './ichimoku-cloud';
import { settingsProblem, STRATEGIES } from './strategy.registry';
import { Bar, Setup, Strategy } from './strategy.types';

const at = (time: string, day = '2026-06-10') => Date.parse(`${day}T${time}:00+05:30`) / 1000;

/** One-minute candles of `days` weekdays from a repeatable random walk. */
function walk(days: number, seed: number): Bar[] {
  let state = seed;
  const random = () => { state = (state * 48271) % 2147483647; return state / 2147483647 - 0.5; };
  const bars: Bar[] = [];
  let price = 25_000;
  let drift = 0;
  for (let d = 0; bars.length < days * 375; d += 1) {
    const day = new Date(Date.UTC(2026, 0, 5 + d));
    if (day.getUTCDay() % 6 === 0) continue;
    const open = at('09:15', day.toISOString().slice(0, 10));
    for (let m = 0; m < 375; m += 1) {
      if (m % 90 === 0) drift = random() * 3;
      const from = price;
      price += drift + random() * 12;
      bars.push({ time: open + m * 60, open: from, high: Math.max(from, price) + 1, low: Math.min(from, price) - 1, close: price });
    }
  }
  return bars;
}

/** Buys at 100 with the stop at 90 when the 10:00 candle closes; sells by the closes of the later candles. */
const STUB: Strategy = {
  id: 'STUB', name: 'Stub', side: 'BUY', oneAtATime: true, threeParts: true,
  evaluate: (bars): Setup | null => (bars[bars.length - 1].time === at('10:00')
    ? { side: 'BUY', entryType: 'MARKET', entry: 100, stopLoss: 90, barTime: at('10:00') } : null),
  partExits: (bars, i) => [
    ...(bars[i].close < 108 ? [{ part: 'CONVERSION' }] : []), ...(bars[i].close < 104 ? [{ part: 'BASE' }] : []),
    ...(bars[i].close < 98 ? [{ part: 'CLOUD', all: true }] : []),
  ],
};
/** A flat minute at every price; candles are 5 minutes long. */
function stubDay(prices: Record<string, number>) {
  const minutes: Bar[] = [];
  let price = 100;
  for (let time = at('10:00'); time <= at('15:20'); time += 60) {
    const clock = new Date((time + 19_800) * 1000).toISOString().slice(11, 16);
    price = prices[clock] ?? price;
    minutes.push({ time, open: price, high: price, low: price, close: price });
  }
  return runDay(STUB, { slBufferPoints: 0 }, groupMinutes(minutes, 5), minutes, 5, '2026-06-10', 10)[0].result;
}

describe('India Ichimoku Cloud', () => {
  it('sells a third at each line, once, at the minute after the candle, and the rest at the cloud', () => {
    expect(stubDay({ '10:07': 110, '10:17': 106, '10:32': 102, '10:47': 95 })).toMatchObject({
      reason: 'CLOUD',
      parts: [
        // 10:05 and 10:10 close at 110; 10:15 closes at 106.
        { reason: 'CONVERSION', fill: { spot: 106, bar: { time: at('10:20') } } },
        { reason: 'BASE', fill: { spot: 102, bar: { time: at('10:35') } } },
        { reason: 'CLOUD', fill: { spot: 95, bar: { time: at('10:50') } } },
      ],
    });
  });

  it('sells everything left at the stop and at 3:15', () => {
    expect(stubDay({ '10:07': 110, '10:17': 106, '10:23': 85 })).toMatchObject({
      reason: 'STOP_LOSS', parts: [{ reason: 'CONVERSION' }, { reason: 'STOP_LOSS' }, { reason: 'STOP_LOSS' }],
    });
    const held = stubDay({ '10:04': 110 });
    expect(held).toMatchObject({ reason: 'SQUARE_OFF', exit: { bar: { time: at('15:15') } } });
    expect((held as { parts: unknown[] }).parts).toHaveLength(3);
  });

  it('live reading of the candles gives the same trades as the backtest', () => {
    const minutes = walk(90, 7);
    const strategy = ichimokuCloud();
    let compared = 0;
    for (const timeframe of [5, 15]) {
      const candles = groupMinutes(minutes, timeframe);
      const days = [...new Set(minutes.map((bar) => istClock(bar.time).day))].slice(-24);
      for (const day of days) {
        const today = minutes.filter((bar) => istClock(bar.time).day === day);
        const tested = runDay(strategy, { slBufferPoints: 0 }, candles, today, timeframe, day, 45).map(({ setup, result }) => (
          result && result !== 'NO_DATA'
            ? { bar: setup.barTime, in: result.entry.bar.time, reason: result.reason, out: result.exit.bar.time, parts: result.parts!.map((p) => [p.reason, p.fill.bar.time]) }
            : { bar: setup.barTime }));
        // The live engine, looking at the opening of every minute.
        type Live = { setup: Setup; in?: number; state: Record<string, unknown>; parts: Array<[string, number]> };
        const live: unknown[] = [];
        let open: Live | null = null;
        let seen = 0;
        for (const { time: now, open: spot } of today) {
          const closed = candles.filter((bar) => bar.time + timeframe * 60 <= now && bar.time > now - 45 * 86_400);
          const due = lastClosedBarStart(now, timeframe);
          const trade = open && {
            side: open.setup.side, entryType: 'MARKET' as const, spotEntry: open.setup.entry, spotStop: open.setup.stopLoss, target1Done: false,
            tradingDay: day, exitRequested: false, barTime: open.setup.barTime, ...open.state,
          };
          if (open && trade && open.in === undefined) {
            if (decideWaiting(trade, spot, now) === 'ENTER') open.in = now;
            else { live.push({ bar: open.setup.barTime }); open = null; }
          } else if (open && trade) {
            Object.assign(open.state, readPartExits(strategy, trade, closed, due!)!);
            const reason = decideExit({ ...trade, ...open.state }, spot, now);
            const wanted = (open.state.partsDue as string[]).slice(open.parts.length);
            if (reason) {
              while (open.parts.length < 3) open.parts.push([reason, now]);
              live.push({ bar: open.setup.barTime, in: open.in, reason, out: now, parts: open.parts });
              open = null;
            } else for (const part of wanted) open.parts.push([part, now]);
          }
          if (!open && due !== null && due > seen && now < at('15:15', day)) {
            const setup = strategy.evaluate(closed, { slBufferPoints: 0 }, 0);
            if (setup) {
              open = { setup, state: {}, parts: [] };
              if (decideWaiting({ ...setup, entryType: 'MARKET', spotEntry: setup.entry, spotStop: setup.stopLoss, target1Done: false, tradingDay: day }, spot, now) === 'ENTER') open.in = now;
              else { live.push({ bar: setup.barTime }); open = null; }
            }
          }
          if (due !== null) seen = due;
        }
        // A stop inside a minute is seen by the live engine at the next price, so those days are left out.
        if (tested.some((row) => 'reason' in row && row.reason === 'STOP_LOSS')) continue;
        expect(live).toEqual(tested);
        compared += tested.length;
      }
    }
    expect(compared).toBeGreaterThan(5);
  });

  it('can be chosen everywhere, needs lots in threes, and has no trailing stop', () => {
    expect(STRATEGIES).toContain(ICHIMOKU_CLOUD);
    expect(ICHIMOKU_CLOUD.configurable).toBe(true);
    expect(settingsProblem('ICHIMOKU_CLOUD', 15, 3, { tradeSide: 'BUY', maxTradesPerDay: 2 })).toBeNull();
    expect(settingsProblem('HAMMER', 15, 3, { tradeSide: 'BUY' })).toMatch(/has no filter/);
    expect(settingsProblem('ICHIMOKU_CLOUD', 15, 3)).toBeNull();
    expect(settingsProblem('ICHIMOKU_CLOUD', 15, 4)).toMatch(/3, 6, 9/);
    expect(settingsProblem('ICHIMOKU_CLOUD', 15, 3, { trailDistanceR: 1 })).toMatch(/trailing stop off/);
  });

  it('leaves strategies with a target as they were', () => {
    const setup: Setup = { side: 'BUY', entry: 110, stopLoss: 90, target: 150, barTime: 0 };
    const minute = (time: string, high: number): Bar => ({ time: at(time), open: 109, high, low: 108, close: 110 });
    expect(followSetup(setup, at('10:15'), [minute('10:15', 111), minute('10:16', 151)])).toMatchObject({ reason: 'TARGET', exit: { spot: 150 } });
  });
});
