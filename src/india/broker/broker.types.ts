import { Bar, Timeframe } from '../strategy/strategy.types';

export const UNDERLYINGS = ['NIFTY', 'BANKNIFTY', 'SENSEX'] as const;
export type Underlying = (typeof UNDERLYINGS)[number];
export type OptionType = 'CE' | 'PE';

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
 * Everything the engine needs from a broker. To add Zerodha, Upstox or Angel One: implement this and
 * register it in broker.registry.ts. The engine and strategies never name a broker.
 * Order placement is deliberately absent: this version only paper trades.
 */
export interface BrokerAdapter {
  readonly id: string;
  readonly name: string;
  /** Throws BrokerAuthError when the login or its data plan does not work. */
  verify(credentials: BrokerCredentials): Promise<void>;
  /** A fresh token before the current one expires, when the broker supports it. */
  renewToken?(credentials: BrokerCredentials): Promise<string>;
  indexRef(underlying: Underlying): InstrumentRef;
  /** Index candles, oldest first. May include the candle still forming. */
  candles(credentials: BrokerCredentials, underlying: Underlying, timeframe: Timeframe, now: number): Promise<Bar[]>;
  /** Last prices keyed by priceKey(); instruments without a price are left out. */
  prices(credentials: BrokerCredentials, refs: InstrumentRef[]): Promise<Map<string, number>>;
  /** At-the-money contract of the nearest expiry on or after `day`. */
  atmOption(underlying: Underlying, spot: number, optionType: OptionType, day: string): Promise<OptionContract>;
}

export const priceKey = (ref: InstrumentRef) => `${ref.segment}:${ref.id}`;
