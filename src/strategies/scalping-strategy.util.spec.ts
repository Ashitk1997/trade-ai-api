import {
  defaultScalpTrailStepOnSave,
  isScalpingStrategyId,
  resolvePointStepTrailForSession,
  resolveScalpPeakLockPct,
} from './scalping-strategy.util';

describe('scalping strategy util', () => {
  it('marks gold and other scalp ids', () => {
    expect(isScalpingStrategyId('GOLD_SCALP_H1')).toBe(true);
    expect(isScalpingStrategyId('GOLD_SCALP_M5')).toBe(true);
    expect(isScalpingStrategyId('MSM_SCALP')).toBe(true);
    expect(isScalpingStrategyId('MTF_TREND_FOLLOWING')).toBe(false);
    expect(isScalpingStrategyId('XAUUSD_MRPC_SCALP')).toBe(true);
  });

  it('uses wick % trail (not step) when step fields are zero', () => {
    expect(
      resolvePointStepTrailForSession({ strategyId: 'GOLD_SCALP', enableTargetTrailing: true }),
    ).toEqual({
      usePointStep: false,
      triggerPoints: 0,
      stepPoints: 0,
      minProfitLockPoints: 0,
      minProfitLockPeakPoints: 0,
    });
  });

  it('ignores legacy step fields on scalp (wick % mode)', () => {
    expect(
      resolvePointStepTrailForSession({
        strategyId: 'GOLD_SCALP_H1',
        trailStepTriggerPoints: 8,
        trailStepSlPoints: 4,
      }),
    ).toEqual({
      usePointStep: false,
      triggerPoints: 0,
      stepPoints: 0,
      minProfitLockPoints: 0,
      minProfitLockPeakPoints: 0,
    });
  });

  it('defaults peak lock pct for scalp', () => {
    expect(resolveScalpPeakLockPct()).toBe(70);
    expect(resolveScalpPeakLockPct(55)).toBe(55);
  });

  it('defaults on save for new scalp session', () => {
    expect(defaultScalpTrailStepOnSave('SRR_SCALP', {}, undefined)).toEqual({
      trailStepTriggerPoints: 0,
      trailStepSlPoints: 0,
      trailMinProfitLockPoints: 0,
      trailMinProfitLockPeakPoints: 0,
    });
  });

  it('clears point-step trail on save for every strategy', () => {
    expect(
      defaultScalpTrailStepOnSave(
        'MTF_TREND_FOLLOWING',
        { trailStepTriggerPoints: 10, trailStepSlPoints: 5 },
        { trailStepTriggerPoints: 10, trailStepSlPoints: 5 },
      ),
    ).toEqual({
      trailStepTriggerPoints: 0,
      trailStepSlPoints: 0,
      trailMinProfitLockPoints: 0,
      trailMinProfitLockPeakPoints: 0,
    });
    expect(
      resolvePointStepTrailForSession({
        strategyId: 'EMA_CROSS',
        trailStepTriggerPoints: 10,
        trailStepSlPoints: 5,
      }),
    ).toMatchObject({ usePointStep: false, triggerPoints: 0, stepPoints: 0 });
  });
});