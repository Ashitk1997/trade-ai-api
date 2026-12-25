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
  /** The broker's own name of the contract for orders, when `symbol` is only for showing. */
  tradingSymbol?: string;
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

/** What the broker's login page adds to our address when it sends the browser back. Only these are passed on. */
export const LOGIN_RETURN_PARAMS = ['tokenId', 'request_token', 'auth_token', 'refresh_token', 'feed_token'] as const;
export type LoginReturn = Partial<Record<(typeof LOGIN_RETURN_PARAMS)[number], string>>;

/** One key the owner enters for a broker in the owner console (API key, secret...). */
export interface BrokerSettingField {
  key: string;
  label: string;
  /** Never sent back to the browser once saved. */
  secret: boolean;
  /** Not needed for the broker to work. */
  optional?: boolean;
  hint?: string;
}

/** An order as the broker reports it, in our words. */
export type OrderStatus = 'OPEN' | 'PARTIAL' | 'FILLED' | 'CANCELLED' | 'REJECTED';

export interface OrderRequest {
  ref: InstrumentRef;
  side: 'BUY' | 'SELL';
  quantity: number;
  /** LIMIT: at `price` or better. STOP_LIMIT: becomes a limit order at `price` once the price reaches `trigger`. */
  type: 'LIMIT' | 'STOP_LIMIT';
  price: number;
  trigger?: number;
  /** Our own id for the order (letters and digits, at most 30), to find it again after a restart. */
  tag: string;
}

export interface OrderState {
  orderId: string;
  status: OrderStatus;
  /** Quantity bought or sold so far, and at what average price. */
  filled: number;
  averagePrice: number;
  /** The broker's reason, for a rejected order. */
  message: string;
}

/** The broker refused the order: it was certainly not placed. Any other error leaves that unknown. */
export class OrderRejectedError extends Error {}

/**
 * Everything the engine needs from a broker. To add another broker: implement this and register it in
 * broker.registry.ts and india-core.module.ts. The owner then turns it on and enters its keys in the owner console. The engine and strategies never name a broker.
 * The order methods are needed only for live trading; a broker without them can still paper trade.
 */
export interface BrokerAdapter {
  readonly id: string;
  readonly name: string;
  /** Steps shown to the user: where to find the client ID and access token. Absent: no pasting, login only. */
  readonly tokenSteps?: string[];
  /** Keys the owner enters in the owner console. */
  readonly settingsFields: BrokerSettingField[];
  /** Shown to the owner in the owner console: where to create the keys. */
  readonly setupSteps: string[];
  /** Before the owner turns it on or off. Default false. */
  readonly enabledByDefault?: boolean;
  /** null = not set up on this server; the user can still paste a token. */
  loginMode?(): BrokerLoginMode | null;
  /** Address of the broker's login page. */
  startLogin?(clientId: string): Promise<string>;
  /** Exchanges what the broker's redirect brought back for a token. */
  finishLogin?(back: LoginReturn): Promise<BrokerCredentials>;
  /** When the token ends, if the token itself does not say. */
  tokenExpiresAt?(accessToken: string): Date;
  /** Throws BrokerAuthError when the login does not work. Says whether it also gives old option prices. */
  verify(credentials: BrokerCredentials): Promise<{ optionHistory: boolean }>;
  /** false: live prices do not come from this login, so paper trading goes on after it has ended. Default true. */
  needsLogin?(): boolean;
  /** A fresh token before the current one expires, when the broker supports it. */
  renewToken?(credentials: BrokerCredentials): Promise<string>;
  indexRef(underlying: Underlying): InstrumentRef;
  /** Index candles of the last `days` (default LOOKBACK_DAYS), oldest first. May include the candle still forming. */
  candles(credentials: BrokerCredentials, underlying: Underlying, timeframe: Timeframe, now: number, days?: number): Promise<Bar[]>;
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
  /** Live: places an intraday order and returns the broker's order id. Throws OrderRejectedError when refused. */
  placeOrder?(credentials: BrokerCredentials, order: OrderRequest): Promise<string>;
  /** Live: the order by the broker's id, or by our tag when the id is not known. null when the broker has no such order. */
  orderState?(credentials: BrokerCredentials, find: { orderId?: string; tag: string }): Promise<OrderState | null>;
  cancelOrder?(credentials: BrokerCredentials, orderId: string): Promise<void>;
  /** Live: intraday quantity held now in this instrument (bought minus sold today). */
  heldQuantity?(credentials: BrokerCredentials, ref: InstrumentRef): Promise<number>;
}

/** True when the broker can place live orders. */
export const canTradeLive = (broker: BrokerAdapter) =>
  Boolean(broker.placeOrder && broker.orderState && broker.cancelOrder && broker.heldQuantity);

export const priceKey = (ref: InstrumentRef) => `${ref.segment}:${ref.id}`;
