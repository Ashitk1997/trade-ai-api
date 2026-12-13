import { createStructuralManagedTradePlan } from './auto-trade-trailing.util';
import { computePeakPctTrailUpdate } from './peak-pct-trail.util';

describe('peak % wick trail', () => {
  it('locks 70% of entry to wick high on BUY', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 1,
      side: 'BUY',
      entryPrice: 4000,
      stopLoss: 3990,
      takeProfit1: 4010,
      takeProfit2: 4020,
      takeProfit3: 4030,
    });
    plan.maxFavorablePrice = 4010;
    const update = computePeakPctTrailUpdate({
      side: 'BUY',
      markPrice: 4008,
      plan,
      symbol: 'XAUUSD',
      peakLockPct: 70,
    });
    expect(update?.stopLoss).toBe(4007);
  });

  it('uses only % at +3 when min lock is 0', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 2,
      side: 'BUY',
      entryPrice: 4000,
      stopLoss: 3990,
      takeProfit1: 4010,
      takeProfit2: 4020,
      takeProfit3: 4030,
    });
    plan.maxFavorablePrice = 4003;
    const update = computePeakPctTrailUpdate({
      side: 'BUY',
      markPrice: 4003,
      plan,
      symbol: 'XAUUSD',
      peakLockPct: 70,
      minProfitLockPoints: 0,
    });
    expect(update?.stopLoss).toBeCloseTo(4002.1, 1);
  });

  it('locks 90% of a 3-point favorable move so the BUY stop is above entry', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 4,
      side: 'BUY',
      entryPrice: 4000,
      stopLoss: 3990,
      takeProfit1: 4010,
      takeProfit2: 4020,
      takeProfit3: 4030,
    });
    plan.maxFavorablePrice = 4003;
    const update = computePeakPctTrailUpdate({
      side: 'BUY',
      markPrice: 4003,
      plan,
      symbol: 'XAUUSD',
      peakLockPct: 90,
      minProfitLockPoints: 0,
    });

    expect(update?.stopLoss).toBeCloseTo(4002.7, 1);
    expect(update?.stopLoss).toBeGreaterThan(plan.entryPrice);
  });

  it('applies both % trail and min book when min lock is 1', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 3,
      side: 'BUY',
      entryPrice: 4000,
      stopLoss: 3990,
      takeProfit1: 4010,
      takeProfit2: 4020,
      takeProfit3: 4030,
    });
    plan.maxFavorablePrice = 4001.2;
    const update = computePeakPctTrailUpdate({
      side: 'BUY',
      markPrice: 4001.2,
      plan,
      symbol: 'XAUUSD',
      peakLockPct: 70,
      minProfitLockPoints: 1,
    });
    expect(update?.stopLoss).toBe(4001);
    plan.stopLoss = update!.stopLoss;
    plan.maxFavorablePrice = 4003;
    const next = computePeakPctTrailUpdate({
      side: 'BUY',
      markPrice: 4003,
      plan,
      symbol: 'XAUUSD',
      peakLockPct: 70,
      minProfitLockPoints: 1,
    });
    expect(next?.stopLoss).toBeCloseTo(4002.1, 1);
  });
});