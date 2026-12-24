import { formatPrice, getPipSize, pipRuleKey } from '../candlestick-strategies/core/pip-calculation.util';
import { LiveSignalEvaluation } from '../strategies/strategy.types';
import { ForexAlertSignal, ForexExitReason } from './forex-alert.schemas';

/**
 * Forex alert rules, the same for every strategy: TP1 is only a message (the stop never moves), the trade ends at TP2
 * or the stop loss, and whatever is still open when the market closes on Friday is closed then.
 */

/** The market closes on Friday 21:00 UTC in summer (22:00 in winter); alerts stop a little before. */
const CLOSE_UTC_MIN = 20 * 60 + 45;
/** It opens on Sunday 22:00 UTC (21:00 in summer); alerts start once it is surely open. */
const OPEN_UTC_MIN = 22 * 60;

export type Tick = { bid: number; ask: number };

/** False from Friday's close to Sunday's open (epoch seconds). */
export function isMarketOpen(now: number): boolean {
  const date = new Date(now * 1000);
  const day = date.getUTCDay();
  const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  if (day === 6) return false;
  if (day === 5) return minute < CLOSE_UTC_MIN;
  if (day === 0) return minute >= OPEN_UTC_MIN;
  return true;
}

export function pipSizeOf(symbol: string): number {
  return getPipSize(symbol);
}

/** Free group step: $2 on gold (20 pips), 10 pips on everything else. */
export function freeStepPips(symbol: string): number {
  return pipRuleKey(symbol) === 'XAUUSD' ? 20 : 10;
}

export function roundPrice(symbol: string, value: number): number {
  return formatPrice(symbol, value);
}

/** Pips for (+) or against (−) the trade, one decimal. */
export function pipsOf(signal: Pick<ForexAlertSignal, 'side' | 'entry' | 'symbol' | 'pipSize'>, price: number): number {
  const pip = signal.pipSize || pipSizeOf(signal.symbol);
  const move = (price - signal.entry) * (signal.side === 'BUY' ? 1 : -1);
  return Math.round((move / pip) * 10) / 10;
}

/** TP1 at 1:1, or halfway when the target is nearer than that. */
export function messageTarget1(symbol: string, entry: number, stop: number, target: number): number {
  const oneToOne = 2 * entry - stop;
  return roundPrice(symbol, Math.abs(oneToOne - entry) < Math.abs(target - entry) ? oneToOne : (entry + target) / 2);
}

export type Plan = {
  side: 'BUY' | 'SELL';
  entry: number;
  stop: number;
  target1: number;
  target1Own: boolean;
  target: number;
};

/**
 * A market entry from an engine's live signal: the entry is the price now (ask to buy, bid to sell), the stop its
 * stop loss, TP2 its second target (else its target, else 1:2), TP1 its first target when that lies before TP2,
 * else 1:1. Null without a usable stop or when the price is already past a level.
 */
export function planFromEvaluation(symbol: string, evaluation: LiveSignalEvaluation, tick: Tick): Plan | null {
  if (evaluation.signal !== 'BUY' && evaluation.signal !== 'SELL') return null;
  const side = evaluation.signal;
  const dir = side === 'BUY' ? 1 : -1;
  const entry = roundPrice(symbol, side === 'BUY' ? tick.ask : tick.bid);
  const stop = evaluation.stopLoss;
  if (!(stop && stop > 0) || (entry - stop) * dir <= 0) return null;
  const risk = Math.abs(entry - stop);
  const beyond = (level?: number) => level !== undefined && level > 0 && (level - entry) * dir > 0;
  const target = roundPrice(symbol, [evaluation.takeProfit2, evaluation.takeProfit, evaluation.takeProfit3].find(beyond) ?? entry + dir * 2 * risk);
  const own = evaluation.takeProfit1;
  const target1Own = beyond(own) && (target - own!) * dir > 0;
  return {
    side,
    entry,
    stop: roundPrice(symbol, stop),
    target1: target1Own ? roundPrice(symbol, own!) : messageTarget1(symbol, entry, stop, target),
    target1Own,
    target,
  };
}

/** What a waiting setup does at these prices. */
export function decideWaiting(signal: ForexAlertSignal, tick: Tick, now: number): 'WAIT' | 'ENTER' | ForexExitReason {
  if (!isMarketOpen(now)) return 'WEEK_END';
  const buy = signal.side === 'BUY';
  // The price a buyer pays / a seller gets, and the side the stop and target are judged on.
  const fill = buy ? tick.ask : tick.bid;
  const mark = buy ? tick.bid : tick.ask;
  if (buy ? mark <= signal.stop : mark >= signal.stop) return 'INVALIDATED';
  const reached = signal.entryType === 'LIMIT'
    ? (buy ? fill <= signal.entry : fill >= signal.entry)
    : (buy ? fill >= signal.entry : fill <= signal.entry);
  if (reached) return 'ENTER';
  if (buy ? mark >= signal.target : mark <= signal.target) return 'MISSED';
  if (signal.expiresAt && now >= signal.expiresAt) return 'EXPIRED';
  return 'WAIT';
}

/** How an open signal ends at these prices, with its exit price; null while it stays open. */
export function decideOpen(signal: ForexAlertSignal, tick: Tick, now: number): { reason: ForexExitReason; price: number } | null {
  const buy = signal.side === 'BUY';
  const mark = buy ? tick.bid : tick.ask;
  if (buy ? mark <= signal.stop : mark >= signal.stop) return { reason: 'STOP_LOSS', price: signal.stop };
  if (buy ? mark >= signal.target : mark <= signal.target) return { reason: 'TARGET', price: signal.target };
  if (!isMarketOpen(now)) return { reason: 'WEEK_END', price: roundPrice(signal.symbol, mark) };
  return null;
}

export function target1Reached(signal: ForexAlertSignal, tick: Tick): boolean {
  if (signal.target1Done) return false;
  const mark = signal.side === 'BUY' ? tick.bid : tick.ask;
  return signal.side === 'BUY' ? mark >= signal.target1 : mark <= signal.target1;
}

/** The price in the trade's favour now (what closing would get). */
/** HIGH: the best price in the trade's favour (to the exit) and its pips over the entry (0 or more). */
export function forexHigh(s: Pick<ForexAlertSignal, 'side' | 'entry' | 'symbol' | 'pipSize' | 'priceHigh' | 'exitPrice'>): { high?: number; highPips?: number } {
  if (s.priceHigh === undefined) return {};
  const prices = [s.priceHigh, ...(s.exitPrice === undefined ? [] : [s.exitPrice])];
  const high = s.side === 'BUY' ? Math.max(...prices) : Math.min(...prices);
  return { high, highPips: Math.max(0, pipsOf(s, high)) };
}

/** The new HIGH when `mark` beats it, else undefined. */
export function betterHigh(s: Pick<ForexAlertSignal, 'side' | 'entry' | 'priceHigh'>, mark: number): number | undefined {
  const now = s.priceHigh ?? s.entry;
  return (s.side === 'BUY' ? mark > now : mark < now) ? mark : undefined;
}

export function markOf(signal: Pick<ForexAlertSignal, 'side'>, tick: Tick): number {
  return signal.side === 'BUY' ? tick.bid : tick.ask;
}
