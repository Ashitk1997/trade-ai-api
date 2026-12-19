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

export interface StrategyParams {
  /** Index points added beyond the pattern high/low for the stop loss. */
  slBufferPoints: number;
}

/** A setup on the index chart. BUY becomes a call (CE), SELL becomes a put (PE). All levels are index prices. */
export interface Setup {
  side: Side;
  /** STOP (default): enter when the index breaks through the entry. LIMIT: enter when it comes back to the entry. */
  entryType?: 'STOP' | 'LIMIT';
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
  /** `freeFrom`: with oneAtATime, when the last trade of the day ended (epoch seconds), else 0. */
  evaluate(closedBars: Bar[], params: StrategyParams, freeFrom?: number): Setup | null;
}
