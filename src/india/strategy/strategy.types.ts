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
  /** Candle length in minutes, set by the backtest, which runs every strategy on any timeframe; missing = the strategy's own. */
  timeframe?: number;
  /** Strategies with `entryUntil`: no new setup at or after this IST time ("HH:MM"). */
  entryUntil?: string;
  /** Only for strategies that are `configurable`; missing = the strategy's own rule. */
  tradeSide?: Side | 'BOTH';
  /** No trade when the SL is further from the entry than this percent of the index; 0 = no limit. */
  maxStopPercent?: number;
  /** Most trades entered in one day; 0 or missing = no limit. Kept by the engine and the backtest, not the strategy. */
  maxTradesPerDay?: number;
  /** Only for strategies with `fvgEntries`: false = that entry is not taken; missing = taken. */
  enablePullback?: boolean;
  enableBreakaway?: boolean;
  enableIfvg?: boolean;
  /** The user's target in R (strategy/target.ts); 0 or missing = the strategy's own. Kept by the engine and the backtest, not the strategy. */
  targetR?: number;
  /** The user's SL in index points from the entry; 0 or missing = the strategy's own. Kept by the engine and the backtest too. */
  stopPoints?: number;
  /** SL trail: at the first target half of the lots is sold and the SL moves to the entry (strategy/target.ts); missing = off. */
  slTrail?: boolean;
}

/** The settings of a `configurable` strategy, or of one with `fvgEntries`, and the SL and target, as they are saved on it. */
export type StrategyOptions = Pick<StrategyParams, 'tradeSide' | 'maxStopPercent' | 'maxTradesPerDay' | 'targetR' | 'stopPoints' | 'slTrail' | FvgEntryOption>;
export const FVG_ENTRY_OPTIONS = ['enablePullback', 'enableBreakaway', 'enableIfvg'] as const;
export type FvgEntryOption = (typeof FVG_ENTRY_OPTIONS)[number];
export const OPTION_KEYS = ['tradeSide', 'maxStopPercent', 'maxTradesPerDay', 'targetR', 'stopPoints', 'slTrail', ...FVG_ENTRY_OPTIONS] as const;
/** Only the options that are set. */
export const optionsOf = (from: StrategyOptions): StrategyOptions =>
  Object.fromEntries(OPTION_KEYS.filter((key) => from[key] !== undefined && from[key] !== null).map((key) => [key, from[key]]));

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
  /** Only with an SL chosen by the user: the strategy's own SL, at which a setup that still waits is cancelled. */
  cancelAt?: number;
  /** Optional: half is sold here (whole lots, 1 lot is held), then the stop moves to the entry. */
  target1?: number;
  /** Missing only when the strategy has its own exits (`partExits`) and the user chose no target. */
  target?: number;
  /** Start of the candle that completed the setup. */
  barTime: number;
}

export interface PartExit {
  /** The line the candle closed beyond. What that sells is decided in engine/part-exits.ts. */
  part: string;
  /** Sells whatever is left. */
  all?: boolean;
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
  /** Live only these timeframes; all when missing. A backtest may use any. */
  readonly timeframes?: readonly Timeframe[];
  /** Lots must be 2, 4, 6…, because half is sold at the first target. */
  readonly evenLots?: boolean;
  /** Days of candles it needs before the traded day, when more than LOOKBACK_DAYS. */
  readonly lookbackDays?: number;
  /**
   * Its own exits instead of a target: the lines that candle `i` closed beyond. Each sells a part of the lots
   * (engine/part-exits.ts); the stop and 15:15 still end the trade.
   */
  readonly partExits?: (candles: Bar[], i: number, side: Side) => PartExit[];
  /** Takes the StrategyOptions (side, widest SL, trades per day). Needs oneAtATime. */
  readonly configurable?: boolean;
  /** Each of the three FVG entries can be switched on or off (FVG_ENTRY_OPTIONS). */
  readonly fvgEntries?: boolean;
  /** The user cannot choose another SL or target (StrategyParams.stopPoints, targetR). */
  readonly fixedTarget?: boolean;
  /** Suggested SL buffer in index points. */
  readonly defaultSlBuffer?: number;
  /** No new setup while the last one is waiting or open. */
  readonly oneAtATime?: boolean;
  /**
   * Its exit (`partExits`, always everything) and its next setup on the other side come from the same candle: the new
   * trade opens as soon as the old one is closed. Needs oneAtATime.
   */
  readonly flips?: boolean;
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
