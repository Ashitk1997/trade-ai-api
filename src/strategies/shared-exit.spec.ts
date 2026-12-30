import { followAtrTrail, followPeakTrail, planTarget } from '../auto-trade/shared-exit-auto-trade';
import type { ManagedTradePlan } from '../auto-trade/auto-trade-trailing.util';
import { backtestExitRule, sharedExitMode, sharedLevelsTradable, stopTooClose, trailedStop } from './shared-exit';
import type { PriceBar } from './strategy.types';

const plan = (extra: Partial<ManagedTradePlan> = {}): ManagedTradePlan => ({
  ticket: 1, side: 'BUY', entryPrice: 100, stopLoss: 90, takeProfit1: 110, takeProfit2: 120, takeProfit3: 130, trailStage: 0,
  exitMode: 'TP1', exitTarget: 'TP1', trailRule: 'PEAK', trailLockPct: 50, trailFromSec: 600, filledAtSec: 570, ...extra,
});
const bar = (time: number, high: number, low: number, close = low): PriceBar => ({ time: time + 10_800, timeUtc: time, open: low, high, low, close });

describe('Exit rules of auto trade, as in the backtest', () => {
  it('keeps half of the best move and never moves the SL back', () => {
    expect(trailedStop({ side: 'BUY', fill: 100, stopLoss: 90, best: 106, lockPct: 50, symbol: 'XAUUSD' })).toBe(103);
    expect(trailedStop({ side: 'BUY', fill: 100, stopLoss: 104, best: 106, lockPct: 50, symbol: 'XAUUSD' })).toBe(104);
    expect(trailedStop({ side: 'SELL', fill: 100, stopLoss: 110, best: 100.2, lockPct: 50, symbol: 'XAUUSD' })).toBe(110);
  });

  it('counts the price only after the candle of the setup, and no candle from before the fill', () => {
    const now = { bid: 101, ask: 101.3, symbol: 'XAUUSD' };
    expect(followPeakTrail(plan(), { ...now, nowSec: 599 })).toBeNull();
    expect(followPeakTrail(plan(), { ...now, nowSec: 605 })).toEqual({ best: 101, stopLoss: 100.5 });
    const bars = [bar(540, 120, 99), bar(600, 108, 100)];
    expect(followPeakTrail(plan(), { ...now, nowSec: 665, bars })).toEqual({ best: 108, stopLoss: 104 });
    // A SELL can be closed only at the ask.
    expect(followPeakTrail(plan({ side: 'SELL', stopLoss: 110 }), { bid: 96, ask: 96.3, symbol: 'XAUUSD', nowSec: 605 })).toEqual({ best: 96.3, stopLoss: 98.15 });
  });

  it('uses the exit that the backtest has for each strategy', () => {
    expect(backtestExitRule('RSI_REVERSION', 'TP2')).toEqual({ target: 'TP2', trail: 'PEAK', lockPct: 50 });
    expect(backtestExitRule('RSI_REVERSION', 'TRAIL', { trailPeakLockPct: 60 })).toEqual({ target: undefined, trail: 'PEAK', lockPct: 60 });
    expect(backtestExitRule('XAUUSD_MRPC_SWING_H4', 'TRAIL', { trailPeakLockPct: 60 }).lockPct).toBe(50);
    expect(backtestExitRule('XAUUSD_SESSION_BREAKOUT', 'TRAIL')).toMatchObject({ target: 'TP3', trail: 'NONE' });
    expect(backtestExitRule('VOLATILITY_BREAKOUT', 'TP1')).toMatchObject({ trail: 'ATR' });
    expect(backtestExitRule('VOLATILITY_BREAKOUT', 'TP3')).toMatchObject({ target: 'TP3', trail: 'PEAK' });
    expect(planTarget(plan({ exitTarget: 'TP3' }))).toBe(130);
    expect(planTarget(plan({ exitTarget: undefined }))).toBeUndefined();
  });

  it('Volatility Breakout follows the closes at 2 ATR, only after the entry', () => {
    const bars = Array.from({ length: 40 }, (_, i) => bar(i * 300, 101 + i, 99 + i, 100 + i));
    // Every candle is 2 points long and one higher: ATR 2, so the SL is 4 points below the last close.
    expect(followAtrTrail(plan({ trailRule: 'ATR', trailFromSec: 0 }), bars, { atrPeriod: 14, trailAtrMultiplier: 2 }, 0)).toBeCloseTo(135, 1);
    expect(followAtrTrail(plan({ trailRule: 'ATR', trailFromSec: 40 * 300 }), bars, { atrPeriod: 14, trailAtrMultiplier: 2 }, 0)).toBe(90);
  });

  it('refuses levels a broker would refuse', () => {
    expect(sharedLevelsTradable(100, 90, 100.1)).toBe(false);
    expect(sharedLevelsTradable(100, 90)).toBe(true);
    expect(stopTooClose('BUY', 100.1, 100)).toBe(true);
    expect(stopTooClose('SELL', 99.5, 100)).toBe(false);
    expect(sharedExitMode('ALL')).toBe('TP1');
    expect(sharedExitMode('TP4')).toBe('TP3');
  });
});
