import { createStructuralManagedTradePlan } from './auto-trade-trailing.util';
import { computeWickPeakTrailUpdate } from './wick-peak-trail.util';

describe('wick peak trail', () => {
  it('moves buy SL up when peak high increases', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 1,
      side: 'BUY',
      entryPrice: 4000,
      stopLoss: 3990,
      takeProfit1: 4010,
      takeProfit2: 4020,
      takeProfit3: 4030,
    });
    plan.maxFavorablePrice = 4005;
    const update = computeWickPeakTrailUpdate({
      side: 'BUY',
      markPrice: 4005,
      plan,
      trailBufferPoints: 2,
      symbol: 'XAUUSD',
    });
    expect(update?.stopLoss).toBe(4003);
  });
});