import {
  countIstMarketOpenDaysInclusive,
  isStarterMarketTrialActive,
  TRIAL_MARKET_DAYS,
  trialMarketDaysRemaining,
} from './billing-trial.util';

function istDate(y: number, m: number, d: number, h = 10) {
  return new Date(Date.UTC(y, m - 1, d, h - 5, 30));
}

describe('billing trial market days', () => {
  it('skips IST weekend days in the trial window', () => {
    const mon = istDate(2025, 6, 9);
    const sat = istDate(2025, 6, 14);
    expect(countIstMarketOpenDaysInclusive(mon, mon)).toBe(1);
    expect(countIstMarketOpenDaysInclusive(mon, sat)).toBe(5);
    expect(countIstMarketOpenDaysInclusive(mon, istDate(2025, 6, 15))).toBe(5);
    expect(countIstMarketOpenDaysInclusive(mon, istDate(2025, 6, 16))).toBe(6);
  });

  it('allows full TRIAL_MARKET_DAYS market sessions', () => {
    const start = istDate(2025, 6, 9);
    const fri = istDate(2025, 6, 13);
    expect(isStarterMarketTrialActive(start, TRIAL_MARKET_DAYS, fri)).toBe(true);
    expect(trialMarketDaysRemaining(start, TRIAL_MARKET_DAYS, fri)).toBe(0);
    const nextMon = istDate(2025, 6, 16);
    expect(isStarterMarketTrialActive(start, TRIAL_MARKET_DAYS, nextMon)).toBe(false);
  });
});