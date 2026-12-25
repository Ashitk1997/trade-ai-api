import { OptionType, Underlying } from '../broker/broker.types';
import { Strategy } from '../strategy/strategy.types';

/**
 * Calculated option prices (Black-Scholes) for backtests without a broker login: prices of expired options are
 * not free. The volatility comes from India VIX, which is the NIFTY's; FACTOR fits it to at-the-money options of
 * each index. Checked against real prices of 25 November to 24 December 2026 (ATM call plus put, 94 contract days):
 * about 4 percent off on average, and from 09:20 to 15:20 they lost 2.6 percent here and 2.7 percent in the market.
 */
const FACTOR: Record<Underlying, number> = { NIFTY: 1.04, BANKNIFTY: 1.26, SENSEX: 1.04 };
const RATE = 0.065;
const YEAR = 365 * 86_400;
const TICK = 0.05;

/**
 * An option loses its time value while the market moves, not evenly around the clock: counted in calendar hours the
 * session would be a quarter of a day, and every bought option would look too good by the evening. So time to expiry is
 * counted in trading days, split as the squared moves of the three indices were in 2022 to 2026.
 */
const TRADING_DAYS = 252;
const SESSION = 0.52;
const NIGHT = 0.25;
const WEEKEND = 0.45;
/** The session in half hours from 09:15 (the last one is 15 minutes): the open and the last hour move most. */
const HALF_HOURS = [0.128, 0.047, 0.037, 0.029, 0.026, 0.025, 0.028, 0.027, 0.029, 0.033, 0.032, 0.052, 0.015];
const HALF_HOURS_SUM = HALF_HOURS.reduce((sum, part) => sum + part, 0);
const SESSION_MINUTES = 375;
const DAY = 86_400;
/** IST midnight is 18:30 UTC of the day before. */
const IST = 19_800;

/** Trading days (with fractions) from `time` to 15:30 of the expiry day. Holidays count as a session. */
export function tradingDaysLeft(time: number, expiry: string): number {
  const today = Math.floor((time + IST) / DAY);
  const last = Date.parse(`${expiry}T00:00:00Z`) / 1000 / DAY;
  const weekday = (day: number) => (day + 4) % 7; // 1970-01-01 was a Thursday
  const isWeekend = (day: number) => weekday(day) === 0 || weekday(day) === 6;
  let left = 0;
  if (!isWeekend(today) && today <= last) {
    const minutes = (time + IST - today * DAY) / 60 - 555;
    HALF_HOURS.forEach((part, i) => {
      const start = i * 30;
      const end = Math.min(SESSION_MINUTES, start + 30);
      left += (part / HALF_HOURS_SUM) * SESSION * Math.min(1, Math.max(0, (end - minutes) / (end - start)));
    });
  }
  for (let day = today + 1; day <= last; day += 1) {
    if (!isWeekend(day)) left += SESSION + (weekday(day) === 1 ? WEEKEND : NIGHT);
  }
  return left;
}

export const volatilityFromVix = (underlying: Underlying, vix: number) => (vix / 100) * FACTOR[underlying];

export interface OptionAt {
  type: OptionType;
  strike: number;
  /** YYYY-MM-DD */
  expiry: string;
  /** Epoch seconds. */
  time: number;
}

/** Share of the normal distribution below x (Abramowitz and Stegun 26.2.17). */
function normal(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail = 0.3989422804 * Math.exp((-x * x) / 2)
    * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x > 0 ? 1 - tail : tail;
}

function exact({ type, strike, expiry, time }: OptionAt, spot: number, volatility: number): number {
  const years = Math.max(300, Date.parse(`${expiry}T15:30:00+05:30`) / 1000 - time) / YEAR;
  const spread = volatility * Math.sqrt(Math.max(0.005, tradingDaysLeft(time, expiry)) / TRADING_DAYS);
  const d1 = (Math.log(spot / strike) + RATE * years) / spread + spread / 2;
  const later = strike * Math.exp(-RATE * years);
  return type === 'CE'
    ? spot * normal(d1) - later * normal(d1 - spread)
    : later * normal(spread - d1) - spot * normal(-d1);
}

/** Price of one option when the index is at `spot`, rounded to the exchange's price step. */
export function optionPremium(option: OptionAt, spot: number, volatility: number): number {
  const ticks = Math.max(1, Math.round(exact(option, spot, volatility) / TICK));
  return Math.round(ticks * TICK * 100) / 100;
}

/** The volatility at which an option has this real price. */
export function impliedVolatility(option: OptionAt, spot: number, price: number): number {
  let low = 0.01;
  let high = 3;
  for (let i = 0; i < 40; i += 1) {
    const middle = (low + high) / 2;
    if (exact(option, spot, middle) > price) high = middle;
    else low = middle;
  }
  return (low + high) / 2;
}

const [TUESDAY, WEDNESDAY, THURSDAY, FRIDAY] = [2, 3, 4, 5];
const dayAfter = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The weekday on which contracts of that date expire, and whether there are only monthly ones. */
function expiryRule(underlying: Underlying, day: string): { weekday: number; monthly: boolean } {
  if (underlying === 'SENSEX') {
    return { weekday: day < '2025-01-01' ? FRIDAY : day < '2025-09-01' ? TUESDAY : THURSDAY, monthly: false };
  }
  if (underlying === 'NIFTY') return { weekday: day < '2025-09-01' ? THURSDAY : TUESDAY, monthly: false };
  const monthly = day > '2024-11-13';
  if (day < '2023-09-04') return { weekday: THURSDAY, monthly };
  if (day < '2025-01-01') return { weekday: WEDNESDAY, monthly };
  return { weekday: day < '2025-09-01' ? THURSDAY : TUESDAY, monthly };
}

/**
 * The nearest expiry on or after `day`. When its weekday was a holiday it is the trading day before.
 * `tradingDays` are the days with prices; after the last of them no holidays are known.
 */
export function nearestExpiry(underlying: Underlying, day: string, tradingDays: Set<string>): string {
  const last = [...tradingDays].reduce((max, one) => (one > max ? one : max), '');
  for (let i = 0; i < 45; i += 1) {
    let expiry = dayAfter(day, i);
    const { weekday, monthly } = expiryRule(underlying, expiry);
    if (new Date(`${expiry}T00:00:00Z`).getUTCDay() !== weekday) continue;
    if (monthly && dayAfter(expiry, 7).slice(0, 7) === expiry.slice(0, 7)) continue;
    while (expiry >= day && expiry <= last && !tradingDays.has(expiry)) expiry = dayAfter(expiry, -1);
    if (expiry >= day) return expiry;
  }
  throw new Error(`No ${underlying} expiry found for ${day}.`);
}

/** Whether the strategy trades this index on this day; some wait for expiry day. The engine asks the broker instead. */
export function tradesOn(strategy: Strategy, underlying: Underlying, day: string, tradingDays: Set<string>): boolean {
  return !strategy.expiryDayOnly?.includes(underlying) || nearestExpiry(underlying, day, tradingDays) === day;
}
