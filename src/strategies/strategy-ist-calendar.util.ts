import { dateFormat } from './date-format.util';
const IST_WEEKEND = new Set(['Sat', 'Sun']);
const MON_TUE_WED = new Set(['Mon', 'Tue', 'Wed']);

/** Short weekday in IST: Mon, Tue, Wed, Thu, Fri, Sat, Sun. */
export function istWeekdayShort(unixSec: number): string {
  return dateFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(
    new Date(unixSec * 1000),
  );
}

export function istCalendarDate(unixSec: number): string {
  return dateFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(unixSec * 1000));
}

/** Today's IST calendar day (YYYY-MM-DD). */
export function istToday(): string {
  return istCalendarDate(Math.floor(Date.now() / 1000));
}

/** Previous IST calendar day (YYYY-MM-DD), for PDH/PDL = yesterday's 1D candle. */
export function istCalendarDayBefore(dateYmd: string): string {
  const ms = new Date(`${dateYmd}T12:00:00+05:30`).getTime() - 86_400_000;
  return istCalendarDate(Math.floor(ms / 1000));
}

/** Gold / FX weekend break in India calendar (Sat–Sun IST). */
export function isIstMarketWeekend(unixSec: number): boolean {
  return IST_WEEKEND.has(istWeekdayShort(unixSec));
}

/** Live alerts and auto entries should pause when spot gold is typically closed. */
export function isFxSpotSessionOpen(nowSec = Math.floor(Date.now() / 1000)): boolean {
  return !isIstMarketWeekend(nowSec);
}

export function tradeOnSelectedDays(unixSec: number, tradingDays: 'ALL' | 'MON_WED' = 'ALL'): boolean {
  if (isIstMarketWeekend(unixSec)) return false;
  if (tradingDays === 'MON_WED') return MON_TUE_WED.has(istWeekdayShort(unixSec));
  return true;
}

export interface IstClockParts {
  day: string;
  month: number;
  hour: number;
  minute: number;
  minutesOfDay: number;
}

/** Calendar day (YYYY-MM-DD) and clock in Asia/Kolkata for a unix second bar open. */
export function istClockParts(unixSec: number): IstClockParts {
  const parts = dateFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(new Date(unixSec * 1000));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const hour = Number(pick('hour'));
  const minute = Number(pick('minute'));
  const month = Number(pick('month'));
  return {
    day: `${pick('year')}-${pick('month')}-${pick('day')}`,
    month,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

export type SessionBreakoutSlot = 'morning' | 'afternoon';

export interface SessionBreakoutIstWindow {
  slot: SessionBreakoutSlot;
  hour: number;
  minute: number;
}

/** Nov–Mar: 03:30 & 12:30 IST. Apr–Oct: 02:30 & 11:30 IST. */
export function sessionBreakoutIstWindows(month: number): SessionBreakoutIstWindow[] {
  const winter = month === 11 || month === 12 || month <= 3;
  if (winter) {
    return [
      { slot: 'morning', hour: 3, minute: 30 },
      { slot: 'afternoon', hour: 12, minute: 30 },
    ];
  }
  return [
    { slot: 'morning', hour: 2, minute: 30 },
    { slot: 'afternoon', hour: 11, minute: 30 },
  ];
}
