import { Bar, Timeframe } from '../strategy/strategy.types';

export const UNDERLYINGS = ['NIFTY', 'BANKNIFTY', 'SENSEX'] as const;
export type Underlying = (typeof UNDERLYINGS)[number];
export type OptionType = 'CE' | 'PE';
/** Distance between two strikes, in index points. */
export const STRIKE_STEP: Record<Underlying, number> = { NIFTY: 50, BANKNIFTY: 100, SENSEX: 100 };
/** Days of index candles a strategy sees. The same live and in a backtest, or the results would differ. */
export const LOOKBACK_DAYS = 10;

/** One minute of a rolling option series; its strike changes when the index moves. */
export interface OptionBar extends Bar {
  strike: number;
}

/** One tradable or quotable instrument. `segment` and `id` mean whatever the owning broker uses. */
export interface InstrumentRef {
  segment: string;
  id: string;
}

export interface OptionContract extends InstrumentRef {
  underlying: Underlying;
  symbol: string;
  optionType: OptionType;
  strike: number;
  /** YYYY-MM-DD */
  expiry: string;
  lotSize: number;
}

export interface BrokerCredentials {
  clientId: string;
  accessToken: string;
}

export class BrokerAuthError extends Error {}

/**
 * Login on the broker's own page (mobile number, OTP, PIN). Our app never sees those.
 * 'client' = the user enters the client id first. 'direct' = nothing is needed first.
 */
export type BrokerLoginMode = 'client' | 'direct';

/**
 * Everything the engine needs from a broker. To add Zerodha, Upstox or Angel One: implement this and
 * register it in broker.registry.ts. The engine and strategies never name a broker.
 * Order placement is deliberately absent: this version only paper trades.
 */
export interface BrokerAdapter {
  readonly id: string;
  readonly name: string;
  /** Steps shown to the user: where to find the client ID and access token. */
  readonly tokenSteps: string[];
  /** null = not set up on this server; the user can still paste a token. */
  loginMode?(): BrokerLoginMode | null;
  /** Address of the broker's login page. */
  startLogin?(clientId: string): Promise<string>;
  /** Exchanges the one-time id from the broker's redirect for a token. */
  finishLogin?(tokenId: string): Promise<BrokerCredentials>;
  /** Throws BrokerAuthError when the login does not work. Says whether it also gives old option prices. */
  verify(credentials: BrokerCredentials): Promise<{ optionHistory: boolean }>;
  /** false: live prices do not come from this login, so paper trading goes on after it has ended. Default true. */
  needsLogin?(): boolean;
  /** A fresh token before the current one expires, when the broker supports it. */
  renewToken?(credentials: BrokerCredentials): Promise<string>;
  indexRef(underlying: Underlying): InstrumentRef;
  /** Index candles, oldest first. May include the candle still forming. */
  candles(credentials: BrokerCredentials, underlying: Underlying, timeframe: Timeframe, now: number): Promise<Bar[]>;
  /** Last prices keyed by priceKey(); instruments without a price are left out. */
  prices(credentials: BrokerCredentials, refs: InstrumentRef[]): Promise<Map<string, number>>;
  /** Backtest: index candles of past days, both days included, at most 90 days. */
  indexHistory?(credentials: BrokerCredentials, underlying: Underlying, timeframe: Timeframe, from: string, to: string): Promise<Bar[]>;
  /**
   * Backtest: one-minute prices on a past day of the nearest expiry, for the strike `offset` steps above (or
   * below, when negative) the at-the-money strike of each minute. Empty when there is no data.
   */
  optionHistory?(credentials: BrokerCredentials, underlying: Underlying, optionType: OptionType, offset: number, day: string): Promise<OptionBar[]>;
  /** At-the-money contract of the nearest expiry on or after `day`. */
  atmOption(underlying: Underlying, spot: number, optionType: OptionType, day: string): Promise<OptionContract>;
}

export const priceKey = (ref: InstrumentRef) => `${ref.segment}:${ref.id}`;
