import { istCalendarDate, isIstMarketWeekend } from '../strategies/strategy-ist-calendar.util';

import { FREE_TRIAL_MARKET_DAYS } from './billing-plans.defaults';

/** Free signup trial length in FX/gold market-open days (IST Mon–Fri). */
export const TRIAL_MARKET_DAYS = FREE_TRIAL_MARKET_DAYS;

function istNoonUnix(ymd: string): number {
  return Math.floor(new Date(`${ymd}T12:00:00+05:30`).getTime() / 1000);
}

function addIstCalendarDays(ymd: string, delta: number): string {
  const base = new Date(`${ymd}T12:00:00+05:30`);
  base.setUTCDate(base.getUTCDate() + delta);
  return istCalendarDate(Math.floor(base.getTime() / 1000));
}

/** Inclusive count of IST market-open calendar days from `from` through `to`. Weekends are skipped. */
export function countIstMarketOpenDaysInclusive(from: Date, to: Date): number {
  const endSec = Math.floor(to.getTime() / 1000);
  const startSec = Math.floor(from.getTime() / 1000);
  if (endSec < startSec) return 0;

  let count = 0;
  let cursor = istCalendarDate(startSec);
  const endDate = istCalendarDate(endSec);
  while (cursor <= endDate) {
    if (!isIstMarketWeekend(istNoonUnix(cursor))) count += 1;
    cursor = addIstCalendarDays(cursor, 1);
  }
  return count;
}

export function trialMarketDaysUsed(trialStartedAt: Date, now = new Date()): number {
  return countIstMarketOpenDaysInclusive(trialStartedAt, now);
}

export function isStarterMarketTrialActive(
  trialStartedAt: Date,
  totalDays = TRIAL_MARKET_DAYS,
  now = new Date(),
): boolean {
  return trialMarketDaysUsed(trialStartedAt, now) <= totalDays;
}

export function trialMarketDaysRemaining(
  trialStartedAt: Date,
  totalDays = TRIAL_MARKET_DAYS,
  now = new Date(),
): number {
  const used = trialMarketDaysUsed(trialStartedAt, now);
  return Math.max(0, totalDays - used);
}