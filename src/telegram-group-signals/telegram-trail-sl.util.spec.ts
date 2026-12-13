import { computeTgEntryStepTrailStop } from './telegram-trail-sl.util';

describe('computeTgEntryStepTrailStop', () => {
  it('BUY: first step at +25 MFE locks entry+5', () => {
    const out = computeTgEntryStepTrailStop({
      side: 'BUY',
      entryPrice: 4000,
      markPrice: 4025,
      currentStopLoss: 3980,
      trailStartPoints: 20,
      trailStepPoints: 5,
      symbol: 'XAUUSD',
    });
    expect(out?.stopLoss).toBe(4005);
    expect(out?.trailStepsApplied).toBe(1);
  });

  it('BUY: second step at +40 MFE locks entry+10', () => {
    const out = computeTgEntryStepTrailStop({
      side: 'BUY',
      entryPrice: 4000,
      markPrice: 4040,
      currentStopLoss: 4005,
      trailStartPoints: 20,
      trailStepPoints: 5,
      symbol: 'XAUUSD',
    });
    expect(out?.stopLoss).toBe(4010);
    expect(out?.trailStepsApplied).toBe(2);
  });

  it('SELL: steps below entry', () => {
    const out = computeTgEntryStepTrailStop({
      side: 'SELL',
      entryPrice: 4000,
      markPrice: 3975,
      currentStopLoss: 4020,
      trailStartPoints: 20,
      trailStepPoints: 5,
      symbol: 'XAUUSD',
    });
    expect(out?.stopLoss).toBe(3995);
  });
});