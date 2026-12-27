import { followSetup, groupMinutes, runDay } from '../backtest/simulate';
import { averageExit, readPartExits } from '../engine/part-exits';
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
  id: 'STUB', name: 'Stub', side: 'BUY', oneAtATime: true,
  evaluate: (bars): Setup | null => (bars[bars.length - 1].time === at('10:00')
    ? { side: 'BUY', entryType: 'MARKET', entry: 100, stopLoss: 90, barTime: at('10:00') } : null),
  partExits: (bars, i) => [
    ...(bars[i].close < 108 ? [{ part: 'CONVERSION' }] : []), ...(bars[i].close < 104 ? [{ part: 'BASE' }] : []),
    ...(bars[i].close < 98 ? [{ part: 'CLOUD', all: true }] : []),
  ],
};
/** A flat minute at every price; candles are 5 minutes long. */
function stubDay(prices: Record<string, number>, lots = 3) {
  const minutes: Bar[] = [];
  let price = 100;
  for (let time = at('10:00'); time <= at('15:20'); time += 60) {
    const clock = new Date((time + 19_800) * 1000).toISOString().slice(11, 16);
    price = prices[clock] ?? price;
    minutes.push({ time, open: price, high: price, low: price, close: price });
  }
  return runDay(STUB, { slBufferPoints: 0 }, groupMinutes(minutes, 5), minutes, 5, '2026-06-10', 10, {}, lots)[0].result;
}

describe('India Ichimoku Cloud', () => {
  it('buys on the cross of the leading spans with the SL at the candle before, and the opposite cross ends it and opens the other side', () => {
    const minutes = walk(60, 7);
    const candles = groupMinutes(minutes, 5);
    const mid = (i: number, period: number) => {
      const part = candles.slice(i - period + 1, i + 1);
      return (Math.max(...part.map((bar) => bar.high)) + Math.min(...part.map((bar) => bar.low))) / 2;
    };
    // Spans that only touch keep the side they had.
    let side = false;
    const sides = candles.map((_, i) => {
      const gap = i < 51 ? 0 : (mid(i, 9) + mid(i, 26)) / 2 - mid(i, 52);
      return (side = gap === 0 ? side : gap > 0);
    });
    const above = (i: number) => sides[i];
    const crossed = (time: number) => {
      const i = candles.findIndex((bar) => bar.time === time);
      return i > 52 && above(i) !== above(i - 1);
    };
    let turned = 0;
    let trades = 0;
    for (const day of [...new Set(minutes.map((bar) => istClock(bar.time).day))].slice(-40)) {
      const rows = runDay(ICHIMOKU_CLOUD, { slBufferPoints: 2, maxStopPercent: 0 }, candles, minutes.filter((bar) => istClock(bar.time).day === day), 5, day, 45);
      for (const [n, { setup, result }] of rows.entries()) {
        const i = candles.findIndex((bar) => bar.time === setup.barTime);
        expect(crossed(setup.barTime)).toBe(true);
        expect(setup.side).toBe(above(i) ? 'BUY' : 'SELL');
        expect(setup.stopLoss).toBeCloseTo(above(i) ? candles[i - 1].low - 2 : candles[i - 1].high + 2, 2);
        if (!result || result === 'NO_DATA') continue;
        trades += 1;
        expect(result.parts).toHaveLength(1);
        if (result.reason !== 'CLOUD') continue;
        expect(crossed(result.exit.bar.time - 300)).toBe(true);
        const next = rows[n + 1];
        if (next && next.setup.barTime + 300 === result.exit.bar.time) {
          expect(next.setup.side).not.toBe(setup.side);
          turned += 1;
        }
      }
    }
    expect(trades).toBeGreaterThan(15);
    expect(turned).toBeGreaterThan(0);
  });

  it('takes no trade whose SL, with the buffer, is wider than the chosen percent of the index: 0.2 unless changed, 0 = any', () => {
    const candles = groupMinutes(walk(60, 7), 15);
    const setups = (params: { slBufferPoints: number; maxStopPercent?: number }) => candles.flatMap((_, i) => {
      const setup = i < 60 ? null : ICHIMOKU_CLOUD.evaluate(candles.slice(i - 59, i + 1), params);
      return setup ? [{ at: setup.barTime, wide: (100 * Math.abs(setup.entry - setup.stopLoss)) / setup.entry }] : [];
    });
    const all = setups({ slBufferPoints: 0, maxStopPercent: 0 });
    const within = (limit: number) => all.filter((row) => row.wide <= limit);
    expect(within(0.2).length).toBeGreaterThan(3);
    expect(within(0.2).length).toBeLessThan(all.length);
    expect(setups({ slBufferPoints: 0 })).toEqual(within(0.2));
    expect(setups({ slBufferPoints: 0, maxStopPercent: 0.1 })).toEqual(within(0.1));
    // 25 points of buffer are 0.1% of the index: the limit counts the SL that is really used.
    const buffered = setups({ slBufferPoints: 25 });
    expect(buffered.length).toBeLessThan(within(0.2).length);
    expect(buffered.every((row) => row.wide <= 0.2)).toBe(true);
  });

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

  /** What was sold, where the index was, and how many lots. */
  const sales = (prices: Record<string, number>, lots: number) => (
    (stubDay(prices, lots) as { parts: Array<{ reason: string; lots: number; fill: { spot: number } }> })
      .parts.map((part) => `${part.reason} ${part.lots} @${part.fill.spot}`));

  it('one lot leaves at the conversion line', () => {
    expect(sales({ '10:07': 110, '10:17': 106, '10:32': 102 }, 1)).toEqual(['CONVERSION 1 @106']);
    expect(stubDay({ '10:07': 110, '10:17': 106 }, 1)).toMatchObject({ reason: 'CONVERSION' });
  });

  it('two lots leave one by one: the second at the base line when the price goes on falling', () => {
    expect(sales({ '10:07': 110, '10:17': 106, '10:32': 102, '10:47': 95 }, 2)).toEqual(['CONVERSION 1 @106', 'BASE 1 @102']);
  });

  it('after the price came back over a line, the next part leaves at whichever line breaks first', () => {
    // 106 stays below the conversion line: nothing more. Back at 112, then 107: the conversion line again.
    const again = { '10:07': 110, '10:17': 106, '10:32': 112, '10:47': 107, '11:02': 102 };
    expect(sales(again, 2)).toEqual(['CONVERSION 1 @106', 'CONVERSION 1 @107']);
    expect(sales(again, 3)).toEqual(['CONVERSION 1 @106', 'CONVERSION 1 @107', 'BASE 1 @102']);
  });

  it('takes any number of lots, always whole ones', () => {
    const fall = { '10:07': 110, '10:17': 106, '10:32': 102, '10:47': 95 };
    expect(sales(fall, 4)).toEqual(['CONVERSION 1 @106', 'BASE 1 @102', 'CLOUD 2 @95']);
    expect(sales(fall, 5)).toEqual(['CONVERSION 1 @106', 'BASE 2 @102', 'CLOUD 2 @95']);
    expect(sales(fall, 6)).toEqual(['CONVERSION 2 @106', 'BASE 2 @102', 'CLOUD 2 @95']);
    // One candle through both lines.
    expect(sales({ '10:07': 110, '10:17': 102 }, 2)).toEqual(['BASE 2 @102']);
    expect(sales({ '10:07': 110, '10:17': 102 }, 3).slice(0, 2)).toEqual(['CONVERSION 1 @102', 'BASE 1 @102']);
    expect(averageExit(5, [106, 102], 95)).toBeCloseTo((106 + 2 * 102 + 2 * 95) / 5, 6);
  });

  it('goes on with a trade that was open before the lines were saved', () => {
    const bars: Bar[] = [106, 102].map((close, i) => ({ time: at('10:05') + i * 300, open: close, high: close, low: close, close }));
    const trade = { side: 'BUY' as const, barTime: at('10:00'), lots: 3, partsDue: ['CONVERSION'], partsReadTo: at('10:05') };
    expect(readPartExits(STUB, trade, bars, at('10:10'))).toEqual({ partsReadTo: at('10:10'), partsDue: ['CONVERSION', 'BASE'], partsBroken: ['CONVERSION', 'BASE'] });
  });

  it('sells everything left at the stop and at 3:15', () => {
    expect(stubDay({ '10:07': 110, '10:17': 106, '10:23': 85 })).toMatchObject({
      reason: 'STOP_LOSS', parts: [{ reason: 'CONVERSION', lots: 1 }, { reason: 'STOP_LOSS', lots: 2 }],
    });
    const held = stubDay({ '10:04': 110 });
    expect(held).toMatchObject({ reason: 'SQUARE_OFF', exit: { bar: { time: at('15:15') } } });
    expect((held as { parts: unknown[] }).parts).toMatchObject([{ reason: 'SQUARE_OFF', lots: 3 }]);
  });

  /** The same strategy, but every candle is calculated once: setups and lines do not depend on the lots. */
  function remembered(timeframe: number): Strategy {
    const strategy = ichimokuCloud();
    const setups = new Map<string, Setup | null>();
    const exits = new Map<string, ReturnType<NonNullable<Strategy['partExits']>>>();
    const once = <T>(known: Map<string, T>, key: string, read: () => T): T => {
      if (!known.has(key)) known.set(key, read());
      return known.get(key)!;
    };
    return {
      ...strategy,
      evaluate: (bars, params, from) => once(setups, `${timeframe}:${bars[bars.length - 1].time}`, () => strategy.evaluate(bars, params, from)),
      partExits: (bars, i, side) => once(exits, `${timeframe}:${bars[i].time}:${side}`, () => strategy.partExits!(bars, i, side)),
    };
  }

  it('live reading of the candles gives the same trades as the backtest, with 1 and 3 lots', () => {
    const minutes = walk(90, 7);
    const byDay = new Map<string, Bar[]>();
    for (const bar of minutes) {
      const { day } = istClock(bar.time);
      byDay.set(day, [...byDay.get(day) ?? [], bar]);
    }
    let compared = 0;
    for (const timeframe of [5, 15]) {
      // One each, so that neither side sees what the other calculated.
      const strategy = remembered(timeframe);
      const backtested = remembered(timeframe);
      const candles = groupMinutes(minutes, timeframe);
      const days = [...byDay.keys()].slice(-24);
      for (const lots of [1, 3]) for (const day of days) {
        const today = byDay.get(day)!;
        const tested = runDay(backtested, { slBufferPoints: 0 }, candles, today, timeframe, day, 45, {}, lots).map(({ setup, result }) => (
          result && result !== 'NO_DATA'
            ? { bar: setup.barTime, in: result.entry.bar.time, reason: result.reason, out: result.exit.bar.time, parts: result.parts!.map((p) => [p.reason, p.fill.bar.time]) }
            : { bar: setup.barTime }));
        // The live engine, looking at the opening of every minute.
        type Live = { setup: Setup; in?: number; state: Record<string, unknown>; parts: Array<[string, number]> };
        const live: unknown[] = [];
        let open: Live | null = null;
        let seen = 0;
        let closed: Bar[] = [];
        let closedAt: number | null | undefined;
        for (const { time: now, open: spot, high, low } of today) {
          const due = lastClosedBarStart(now, timeframe);
          // The same closed candles until the next one ends: read once, or every minute would calculate all lines again.
          if (due !== closedAt) {
            // 20 days are more than the 250 candles that a setup reads.
            closed = candles.filter((bar) => bar.time + timeframe * 60 <= now && bar.time > now - 20 * 86_400);
            closedAt = due;
          }
          const trade = open && {
            side: open.setup.side, entryType: 'MARKET' as const, spotEntry: open.setup.entry, spotStop: open.setup.stopLoss, target1Done: false,
            tradingDay: day, exitRequested: false, barTime: open.setup.barTime, lots, ...open.state,
          };
          if (open && trade && open.in === undefined) {
            if (decideWaiting(trade, spot, now) === 'ENTER') open.in = now;
            else { live.push({ bar: open.setup.barTime }); open = null; }
          } else if (open && trade) {
            // Like EngineService.readParts: only when a new candle closed.
            if (due! > ((open.state.partsReadTo as number | undefined) ?? open.setup.barTime)) {
              Object.assign(open.state, readPartExits(strategy, trade, closed, due!)!);
            }
            const reason = decideExit({ ...trade, ...open.state }, spot, now);
            const wanted = ((open.state.partsDue as string[] | undefined) ?? []).slice(open.parts.length);
            if (reason) {
              open.parts.push([reason, now]);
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
          // The prices inside the minute: only the stop can be touched there.
          if (open?.in !== undefined) {
            const { side, stopLoss } = open.setup;
            if (side === 'BUY' ? low <= stopLoss : high >= stopLoss) {
              live.push({ bar: open.setup.barTime, in: open.in, reason: 'STOP_LOSS', out: now, parts: [...open.parts, ['STOP_LOSS', now]] });
              open = null;
            }
          }
        }
        expect(live).toEqual(tested);
        compared += tested.length;
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  it('can be chosen everywhere, takes any number of lots, and has no trailing stop', () => {
    expect(STRATEGIES).toContain(ICHIMOKU_CLOUD);
    expect(ICHIMOKU_CLOUD.configurable).toBe(true);
    expect(settingsProblem('ICHIMOKU_CLOUD', 15, 3, { tradeSide: 'BUY', maxTradesPerDay: 2 })).toBeNull();
    expect(settingsProblem('HAMMER', 15, 3, { tradeSide: 'BUY' })).toMatch(/has no side, max SL/);
    for (const lots of [1, 2, 3, 4, 5]) expect(settingsProblem('ICHIMOKU_CLOUD', 15, lots)).toBeNull();
    expect(settingsProblem('ICHIMOKU_CLOUD', 15, 3, { trailDistanceR: 1 })).toMatch(/trailing stop off/);
  });

  it('leaves strategies with a target as they were', () => {
    const setup: Setup = { side: 'BUY', entry: 110, stopLoss: 90, target: 150, barTime: 0 };
    const minute = (time: string, high: number): Bar => ({ time: at(time), open: 109, high, low: 108, close: 110 });
    expect(followSetup(setup, at('10:15'), [minute('10:15', 111), minute('10:16', 151)])).toMatchObject({ reason: 'TARGET', exit: { spot: 150 } });
  });
});
