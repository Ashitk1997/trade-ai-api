import { groupMinutes } from '../backtest/simulate';
import { decideExit, decideWaiting } from '../engine/rules';
import { simulateFusion } from '../fusion/fusion-backtest';
import { istClock } from '../market/session';
import { FUSION_AI } from './fusion-ai';
import { findStrategy, settingsProblem, STRATEGIES, tradingStrategies } from './strategy.registry';
import type { Bar, Setup } from './strategy.types';

const open915 = (day: string) => Date.parse(`${day}T03:45:00Z`) / 1000;
const DAYS = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23'];
const TEST_DAY = '2026-12-23';

/** Same candles as the Fusion backtest test, with a few swings on the test day so it reverses too. */
function minutes(): Bar[] {
  const out: Bar[] = [];
  let price = 25_000;
  for (const day of DAYS) {
    const start = open915(day);
    for (let i = 0; i < 375; i += 1) {
      const step = day !== TEST_DAY ? -0.05 : i < 165 ? 1 : i < 250 ? -2 : 1.5;
      const openPrice = price;
      price += step;
      out.push({ time: start + i * 60, open: openPrice, high: Math.max(openPrice, price) + 0.5, low: Math.min(openPrice, price) - 0.5, close: price });
    }
  }
  return out;
}

describe('India Fusion AI auto-trade strategy', () => {
  it('makes the same calls as the Fusion AI backtest, at the same candles and levels', () => {
    for (const until of ['13:00', '15:15'] as const) {
      const bars1 = minutes();
      const expected = simulateFusion({
        underlying: 'NIFTY', minutes: bars1, from: TEST_DAY, to: TEST_DAY, alertUntil: until, lotSize: 65, vixAt: () => 14,
      });
      expect(expected.length).toBeGreaterThanOrEqual(until === '13:00' ? 1 : 2);
      const bars5 = groupMinutes(bars1, 5);
      const setups: Setup[] = [];
      for (let i = 0; i < bars5.length; i += 1) {
        if (istClock(bars5[i].time).day !== TEST_DAY) continue;
        // What the engine knows at the scan: its trade still open (a reversal closes it at this scan) and its last setup.
        const scanAt = bars5[i].time + 300 + 20;
        const open = expected.find((trade) => trade.entryAt < scanAt && trade.exitAt >= scanAt);
        const before = expected.filter((trade) => trade.entryAt < scanAt);
        const setup = FUSION_AI.evaluate(bars5.slice(0, i + 1), { slBufferPoints: 0, entryUntil: until }, 0, {
          underlying: 'NIFTY', expiryDay: false,
          ...(open ? { openSide: open.optionType === 'CE' ? 'BUY' : 'SELL' } : {}),
          ...(before.length ? { lastSetupAt: before[before.length - 1].entryAt - 320 } : {}),
        });
        if (setup) setups.push(setup);
      }
      expect(setups.map((setup) => ({
        at: setup.barTime + 320, side: setup.side, entry: setup.entry, stop: setup.stopLoss, target: setup.target, type: setup.entryType,
      }))).toEqual(expected.map((trade) => ({
        at: trade.entryAt, side: trade.optionType === 'CE' ? 'BUY' : 'SELL', entry: trade.spotEntry, stop: trade.spotStop,
        target: trade.spotTarget2, type: 'MARKET',
      })));
      expect(setups.every((setup) => setup.target1 === undefined)).toBe(true);
    }
  });

  it('needs its context, and makes no setup on the side it already holds', () => {
    const bars5 = groupMinutes(minutes(), 5);
    const index = bars5.findIndex((bar) => FUSION_AI.evaluate(bars5.slice(0, bars5.indexOf(bar) + 1), { slBufferPoints: 0 }, 0, {
      underlying: 'NIFTY', expiryDay: false,
    }) !== null);
    expect(index).toBeGreaterThan(0);
    const slice = bars5.slice(0, index + 1);
    const setup = FUSION_AI.evaluate(slice, { slBufferPoints: 0 }, 0, { underlying: 'NIFTY', expiryDay: false })!;
    expect(FUSION_AI.evaluate(slice, { slBufferPoints: 0 })).toBeNull();
    expect(FUSION_AI.evaluate(slice, { slBufferPoints: 0 }, 0, { underlying: 'NIFTY', expiryDay: false, openSide: setup.side })).toBeNull();
    // 15 minutes between two setups.
    expect(FUSION_AI.evaluate(slice, { slBufferPoints: 0 }, 0, {
      underlying: 'NIFTY', expiryDay: false, lastSetupAt: setup.barTime - 600,
    })).toBeNull();
  });

  it('is an auto-trade strategy only, on 5 minutes, with its entry end times', () => {
    expect(findStrategy('FUSION_AI')).toBe(FUSION_AI);
    expect(tradingStrategies()).toContain(FUSION_AI);
    expect(STRATEGIES).not.toContain(FUSION_AI);
    expect(settingsProblem('FUSION_AI', 15, 1)).toContain('5 min');
    expect(settingsProblem('FUSION_AI', 5, 1)).toBeNull();
    expect(settingsProblem('FUSION_AI', 5, 1, { entryUntil: '15:15' })).toBeNull();
    expect(settingsProblem('FUSION_AI', 5, 1, { entryUntil: '15:30' })).toContain('13:00 or 15:15');
    expect(settingsProblem('OPENING_RANGE_RETEST', 5, 2, { entryUntil: '13:00' })).toContain('no entry end time');
  });
});

describe('Market entry and reversal rules', () => {
  const at = open915(TEST_DAY) + 3600;
  const trade = {
    side: 'BUY' as const, entryType: 'MARKET' as const, spotEntry: 25_000, spotStop: 24_970, spotTarget: 25_060, target1Done: false,
    tradingDay: TEST_DAY, exitRequested: false,
  };

  it('buys a market setup at once, even past its target, unless the stop is already hit', () => {
    expect(decideWaiting(trade, 25_000, at)).toBe('ENTER');
    expect(decideWaiting(trade, 25_045, at)).toBe('ENTER');
    expect(decideWaiting(trade, 25_070, at)).toBe('ENTER');
    expect(decideWaiting(trade, 24_960, at)).toBe('INVALIDATED');
  });

  it('exits a reversed trade as REVERSED, a manual close as MANUAL', () => {
    expect(decideExit({ ...trade, exitRequested: true }, 25_010, at)).toBe('MANUAL');
    expect(decideExit({ ...trade, exitRequested: true, reversed: true }, 25_010, at)).toBe('REVERSED');
    expect(decideExit(trade, 25_060, at)).toBe('TARGET');
    expect(decideExit(trade, 24_970, at)).toBe('STOP_LOSS');
  });
});
