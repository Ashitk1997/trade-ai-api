import type { Underlying } from '../broker/broker.types';

export interface Bar {
  /** Candle start, epoch seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export const TIMEFRAMES = [1, 5, 15, 60] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];
export type Side = 'BUY' | 'SELL';
export const ENTRY_TYPES = ['STOP', 'LIMIT', 'MARKET'] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export interface StrategyParams {
  /** Index points added beyond the pattern high/low for the stop loss. */
  slBufferPoints: number;
  /** Strategies with `entryUntil`: no new setup at or after this IST time ("HH:MM"). */
  entryUntil?: string;
}

/** What a strategy with `reverses` is told about its own trades of today and about the day. */
export interface StrategyContext {
  underlying: Underlying;
  /** Today the index's nearest options expire. */
  expiryDay: boolean;
  /** Candle start of the last setup made today (also one that was cancelled). */
  lastSetupAt?: number;
  /** Side of the trade still waiting or open, if any. */
  openSide?: Side;
}

/** A setup on the index chart. BUY becomes a call (CE), SELL becomes a put (PE). All levels are index prices. */
export interface Setup {
  side: Side;
  /**
   * STOP (default): enter when the index breaks through the entry. LIMIT: enter when it comes back to the entry.
   * MARKET: buy at once at the next price (only the stop can still cancel it).
   */
  entryType?: EntryType;
  entry: number;
  stopLoss: number;
  /** Optional: half is sold here, then the stop moves to the entry. Needs `evenLots`. */
  target1?: number;
  target: number;
  /** Start of the candle that completed the setup. */
  barTime: number;
}

/**
 * A strategy only reads closed index candles and returns a setup when the newest one completes it.
 * To add one: implement this and add it to strategy.registry.ts. Nothing else changes.
 */
export interface Strategy {
  readonly id: string;
  readonly name: string;
  /** One or two sentences for customers: what it looks for and how it exits. */
  readonly summary?: string;
  readonly side: Side | 'BOTH';
  /** Only these timeframes; all when missing. */
  readonly timeframes?: readonly Timeframe[];
  /** Lots must be 2, 4, 6…, because half is sold at the first target. */
  readonly evenLots?: boolean;
  /** Suggested SL buffer in index points. */
  readonly defaultSlBuffer?: number;
  /** No new setup while the last one is waiting or open. */
  readonly oneAtATime?: boolean;
  /** On these indices it trades only on the day their nearest options expire. */
  readonly expiryDayOnly?: readonly Underlying[];
  /**
   * A new setup on the other side closes the open trade (exit REVERSED) and is entered in its place. Such a strategy
   * gets a StrategyContext and keeps at most one trade of its own at a time.
   */
  readonly reverses?: boolean;
  /** Takes `entryUntil` from the settings: these choices, the first being the default. */
  readonly entryUntil?: readonly string[];
  /** Paid plan feature needed besides India auto trade. */
  readonly feature?: string;
  /** Has no SL buffer setting (its stop does not come from a pattern). */
  readonly noSlBuffer?: boolean;
  /**
   * `freeFrom`: with oneAtATime, when the last trade of the day ended (epoch seconds), else 0.
   * `context`: only for strategies with `reverses`.
   */
  evaluate(closedBars: Bar[], params: StrategyParams, freeFrom?: number, context?: StrategyContext): Setup | null;
}
