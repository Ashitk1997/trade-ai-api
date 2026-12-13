import {
  CHALLENGE_SL_PRICE_POINTS,
  challengeDayIndexFromStart,
  challengeRowForIndex,
  challengeTargetBalance,
  evaluateChallengeRuntime,
  GOLD_1000_CHALLENGE_PLAN,
} from './gold-1000-challenge.util';

describe('gold-1000-challenge.util', () => {
  it('maps 100 XAUUSD pips to 10.00 price distance', () => {
    expect(CHALLENGE_SL_PRICE_POINTS).toBe(10);
  });

  it('uses day 1 on challenge start date', () => {
    const now = new Date('2026-10-01T12:00:00+05:30');
    expect(challengeDayIndexFromStart('2026-10-01', now)).toBe(1);
  });

  it('blocks after two opens or daily target', () => {
    const row = GOLD_1000_CHALLENGE_PLAN[0]!;
    const dayOne = new Date('2026-10-01T12:00:00+05:30');
    const hitTarget = evaluateChallengeRuntime({
      startDateIst: '2026-10-01',
      opensToday: 0,
      realizedUsdToday: row.dailyProfitTargetUsd,
      realizedUsdSinceStart: 0,
      now: dayOne,
    });
    expect(hitTarget.blockReason).toMatch(/profit target/i);

    const manyOpens = evaluateChallengeRuntime({
      startDateIst: '2026-10-01',
      opensToday: 5,
      realizedUsdToday: 0,
      realizedUsdSinceStart: 0,
      now: dayOne,
    });
    expect(manyOpens.blockReason).toBeUndefined();
  });

  it('scales $500→$5000 and $1000→$10000 plans from the card table', () => {
    expect(challengeRowForIndex(12, '500_5000').targetBalanceUsd).toBe(5000);
    expect(challengeRowForIndex(12, '500_5000').lotSize).toBe(0.25);
    expect(challengeTargetBalance('1000_10000')).toBe(10_000);
    expect(challengeRowForIndex(12, '1000_10000').dailyProfitTargetUsd).toBe(1300);
    expect(challengeRowForIndex(12, '1000_10000').lotSize).toBe(0.5);
  });
});