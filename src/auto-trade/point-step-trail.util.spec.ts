import { createStructuralManagedTradePlan } from './auto-trade-trailing.util';
import { computePointStepTrailUpdate } from './point-step-trail.util';

const lockOpts = { minProfitLockPoints: 1 };

describe('point step trail', () => {
  it('ratchets buy SL every 10 pts by 5 from baseline while price rises', () => {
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
    const update = computePointStepTrailUpdate({
      side: 'BUY',
      markPrice: 4010,
      plan,
      triggerPoints: 10,
      stepPoints: 5,
      symbol: 'XAUUSD',
      ...lockOpts,
    });
    expect(update?.stopLoss).toBe(4001);
    expect(update?.trailStepsApplied).toBe(1);
  });

  it('books min 1 pt when peak reaches +1 (UI value)', () => {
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
    const update = computePointStepTrailUpdate({
      side: 'BUY',
      markPrice: 4001.2,
      plan,
      triggerPoints: 10,
      stepPoints: 5,
      symbol: 'XAUUSD',
      ...lockOpts,
    });
    expect(update?.stopLoss).toBe(4001);
  });

  it('does not book min lock until peak reaches UI pts', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 3,
      side: 'BUY',
      entryPrice: 4000,
      stopLoss: 3990,
      takeProfit1: 4010,
      takeProfit2: 4020,
      takeProfit3: 4030,
    });
    plan.maxFavorablePrice = 4000.5;
    const update = computePointStepTrailUpdate({
      side: 'BUY',
      markPrice: 4000.5,
      plan,
      triggerPoints: 10,
      stepPoints: 5,
      symbol: 'XAUUSD',
      ...lockOpts,
    });
    expect(update).toBeNull();
  });

  it('books 1 pt when peak at least UI min at mark', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 4,
      side: 'BUY',
      entryPrice: 4000,
      stopLoss: 3990,
      takeProfit1: 4010,
      takeProfit2: 4020,
      takeProfit3: 4030,
    });
    plan.maxFavorablePrice = 4002;
    const update = computePointStepTrailUpdate({
      side: 'BUY',
      markPrice: 4001.2,
      plan,
      triggerPoints: 10,
      stepPoints: 5,
      symbol: 'XAUUSD',
      ...lockOpts,
    });
    expect(update?.stopLoss).toBe(4001);
    expect(update?.message).toMatch(/Retrace book/);
  });

  it('ratchets sell SL down every step', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 2,
      side: 'SELL',
      entryPrice: 4000,
      stopLoss: 4010,
      takeProfit1: 3990,
      takeProfit2: 3980,
      takeProfit3: 3970,
    });
    plan.maxFavorablePrice = 3990;
    const update = computePointStepTrailUpdate({
      side: 'SELL',
      markPrice: 3990,
      plan,
      triggerPoints: 10,
      stepPoints: 5,
      symbol: 'XAUUSD',
      ...lockOpts,
    });
    expect(update?.stopLoss).toBe(3999);
  });
});