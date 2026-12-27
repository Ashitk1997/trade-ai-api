import { changedOptions } from '../backtest/backtest-export';
import { runDay } from '../backtest/simulate';
import { premiumLevels } from '../engine/positions';
import type { Trade } from '../engine/schemas';
import { decideExit, decideWaiting } from '../engine/rules';
import { findStrategy, settingsProblem, tradingStrategies } from './strategy.registry';
import { Bar, Setup, Strategy } from './strategy.types';
import { withLevels } from './target';

const at = (clock: string) => Date.parse(`2026-12-16T${clock}+05:30`) / 1000;
const buy: Setup = { side: 'BUY', entry: 100, stopLoss: 90, target: 120, barTime: 0 };

describe('chosen target', () => {
  it('changes only the target, on both sides; nothing chosen = the same setup', () => {
    expect(withLevels(buy, {})).toBe(buy);
    expect(withLevels(buy, { targetR: 0 })).toBe(buy);
    expect([1, 2, 3, 4, 5].map((r) => withLevels(buy, { targetR: r }))).toEqual([110, 120, 130, 140, 150].map((target) => ({ ...buy, target })));
    expect(withLevels({ ...buy, side: 'SELL', stopLoss: 110, target: 80 }, { targetR: 3 })).toMatchObject({ entry: 100, stopLoss: 110, target: 70 });
  });

  it('keeps the first target unless everything is sold at 1:1', () => {
    for (const setup of [{ ...buy, target1: 110 }, { ...buy, side: 'SELL' as const, stopLoss: 110, target1: 90, target: 80 }]) {
      expect(withLevels(setup, { targetR: 1 })).not.toHaveProperty('target1');
      expect(withLevels(setup, { targetR: 4 }).target1).toBe(setup.target1);
    }
  });

  it('with an SL in points: the target follows it, chosen or in the ratio of the strategy; the own SL still cancels', () => {
    expect(withLevels(buy, { stopPoints: 20 })).toEqual({ ...buy, stopLoss: 80, target: 140, cancelAt: 90 });
    expect(withLevels(buy, { stopPoints: 5, targetR: 1 })).toEqual({ ...buy, stopLoss: 95, target: 105, cancelAt: 90 });
    expect(withLevels({ ...buy, side: 'SELL', stopLoss: 110, target1: 90, target: 80 }, { stopPoints: 30 }))
      .toMatchObject({ stopLoss: 130, target1: 70, target: 40, cancelAt: 110 });
    // Its own exits only: no target appears.
    const { target: _, ...ownExits } = buy;
    expect(withLevels(ownExits, { stopPoints: 20 })).not.toHaveProperty('target');
  });

  it('a waiting setup is cancelled at the own SL, not at the chosen one; the open trade is sold at the chosen one', () => {
    const now = at('10:00:00');
    const trade = { side: 'BUY' as const, entryType: 'STOP' as const, spotEntry: 100, spotStop: 95, spotCancel: 80, spotTarget: 110, target1Done: false, tradingDay: '2026-12-16', exitRequested: false };
    expect(decideWaiting(trade, 94, now)).toBe('WAIT');
    expect(decideWaiting(trade, 80, now)).toBe('INVALIDATED');
    expect(decideWaiting(trade, 101, now)).toBe('ENTER');
    expect(decideExit(trade, 94, now)).toBe('STOP_LOSS');
    // A limit order the index jumped over, beyond the chosen SL.
    expect(decideWaiting({ ...trade, entryType: 'LIMIT' }, 94, now)).toBe('INVALIDATED');
  });

  it('shows about what the option costs at the SL and the target', () => {
    const open = {
      status: 'OPEN', side: 'BUY', optionType: 'CE', strike: 25000, expiry: '2026-12-22', spotEntry: 25000, spotAtEntry: 25000,
      spotStop: 24980, spotTarget: 25040, entryPrice: 120, lastPrice: 120, lastSpot: 25000, target1Done: false,
    } as Trade;
    const call = premiumLevels(open, at('10:00:00'));
    expect(call.premiumStop).toBeGreaterThan(107);
    expect(call.premiumStop).toBeLessThan(112);
    expect(call.premiumTarget).toBeGreaterThan(138);
    expect(call.premiumTarget).toBeLessThan(144);
    const put = premiumLevels({ ...open, side: 'SELL', optionType: 'PE', spotStop: 25020, spotTarget: 24960 } as Trade, at('10:00:00'));
    expect(put.premiumStop).toBeLessThan(120);
    expect(put.premiumTarget).toBeGreaterThan(120);
    expect(premiumLevels({ ...open, status: 'WAITING' } as Trade)).toEqual({});
  });

  it('is accepted by every strategy except India Fusion AI', () => {
    for (const { id, timeframes } of tradingStrategies()) {
      const problem = (targetR: number) => settingsProblem(id, timeframes?.[0] ?? 15, 2, { targetR });
      expect(settingsProblem(id, timeframes?.[0] ?? 15, 2, { stopPoints: 20 }) === null).toBe(id !== 'FUSION_AI');
      expect(problem(0)).toBeNull();
      if (id === 'FUSION_AI') expect(problem(3)).toMatch(/own SL and target/);
      else expect(problem(3)).toBeNull();
    }
  });

  it('is named in the files', () => {
    expect(changedOptions({ targetR: 3, stopPoints: 20 })).toBe('SL 20 pts, target 1:3');
    expect(changedOptions({ targetR: 0 })).toBe('');
  });

  describe('Ichimoku Cloud: the target or the opposite cross, whichever is first', () => {
    const minutes = (price: (i: number) => number): Bar[] => Array.from({ length: 375 }, (_, i) => {
      const p = price(i);
      return { time: at('09:15:00') + i * 60, open: p, high: p + 1, low: p - 1, close: p };
    });
    /** Buys 25000, SL 24990, at 10:00; the opposite cross comes with the candle that closes at `cross`. */
    const run = (price: (i: number) => number, targetR: number | undefined, cross = '12:00:00') => {
      const fake: Strategy = {
        ...findStrategy('ICHIMOKU_CLOUD')!,
        evaluate: (bars) => (bars[bars.length - 1].time === at('09:45:00')
          ? { side: 'BUY', entryType: 'MARKET', entry: 25000, stopLoss: 24990, barTime: at('09:45:00') } : null),
        partExits: (candles, i) => (candles[i].time + 900 === at(cross) ? [{ part: 'CLOUD', all: true }] : []),
      };
      const day = minutes(price);
      const candles = day.filter((_, i) => i % 15 === 0);
      const [{ result }] = runDay(fake, { slBufferPoints: 0, targetR }, candles, day, 15, '2026-12-16', 10);
      if (!result || result === 'NO_DATA') throw new Error('no trade');
      return [result.reason, result.exit.spot, result.exit.bar.time];
    };
    const rising = (i: number) => 25000 + Math.max(0, i - 45) * 0.5;

    it('without a target it holds until the cross', () => expect(run(rising, undefined)).toEqual(['CLOUD', 25060, at('12:00:00')]));
    // 25020 is touched by the high of the minute that opens at 25019.
    it('with 1:2 it sells there', () => expect(run(rising, 2)).toEqual(['TARGET', 25020, at('10:38:00')]));
    it('an earlier cross still sells', () => expect(run(rising, 5, '10:30:00')).toEqual(['CLOUD', 25015, at('10:30:00')]));
    it('the stop still comes first', () => expect(run((i) => (i > 50 ? 24980 : 25000), 2)[0]).toBe('STOP_LOSS'));
    it('opened beyond the target: sold at once', () => expect(run((i) => (i >= 45 ? 25030 : 25000), 1)).toEqual(['TARGET', 25030, at('10:00:00')]));
  });
});
