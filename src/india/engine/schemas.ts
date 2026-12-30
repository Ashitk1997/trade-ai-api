import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { ENTRY_TYPES, EntryType } from '../strategy/strategy.types';

@Schema({ collection: 'broker_accounts', timestamps: true })
export class BrokerAccount {
  /** User id (users._id in the main database). One broker login per user. */
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) brokerId!: string;
  @Prop({ required: true }) clientId!: string;
  @Prop({ required: true }) tokenCipher!: string;
  @Prop({ required: true }) tokenExpiresAt!: Date;
  /** The login also gives old option prices, for backtests in rupees. Checked when connecting. */
  @Prop({ default: false }) optionHistory!: boolean;
  @Prop({ default: '' }) lastError!: string;
  /** Live trading limits, set by the user. A live setup bigger than `liveMaxLots` is not bought. */
  @Prop({ default: 2 }) liveMaxLots!: number;
  /** Rupees. When today's live loss (booked and open) reaches it, live trades are sold and none is bought until tomorrow. */
  @Prop({ default: 5_000 }) liveMaxDailyLoss!: number;
  /** IST day on which the daily loss limit was reached. */
  @Prop({ default: '' }) liveHaltedDay!: string;
}
export const BrokerAccountSchema = SchemaFactory.createForClass(BrokerAccount);
BrokerAccountSchema.index({ ownerId: 1 }, { unique: true });

/** A login started on the broker's page and not finished yet. Only the user who started it can finish it. */
@Schema({ collection: 'broker_logins' })
export class BrokerLogin {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) brokerId!: string;
  /** Empty when the broker does not ask for it first. */
  @Prop({ default: '' }) clientId!: string;
  @Prop({ required: true }) expiresAt!: Date;
}
export const BrokerLoginSchema = SchemaFactory.createForClass(BrokerLogin);
BrokerLoginSchema.index({ ownerId: 1 }, { unique: true });
BrokerLoginSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

@Schema({ collection: 'deployments', timestamps: true })
export class Deployment {
  @Prop({ required: true, index: true }) ownerId!: string;
  @Prop({ required: true }) strategyId!: string;
  @Prop({ required: true }) underlying!: string;
  @Prop({ required: true }) timeframe!: number;
  @Prop({ required: true }) lots!: number;
  @Prop({ required: true }) slBufferPoints!: number;
  @Prop({ default: false }) enabled!: boolean;
  /** LIVE: setups place real orders with the broker. Only when live trading is open to this user. */
  @Prop({ type: String, default: 'PAPER', enum: ['PAPER', 'LIVE'] }) mode!: TradeMode;
  /** Start of the newest candle already checked, so a candle is never evaluated twice. */
  @Prop({ default: 0 }) lastBarTime!: number;
  @Prop({ default: '' }) lastError!: string;
  /** Not an error: why a setup other customers wait for is not taken here now. */
  @Prop() note?: string;
  /** Trailing stop, off when `trailDistanceR` is missing. See nextTrailStop in rules.ts. */
  @Prop() trailStartR?: number;
  @Prop() trailDistanceR?: number;
  @Prop({ default: false }) trailRemoveTarget!: boolean;
  /** Strategies with entryUntil (India Fusion AI): no new setup from this IST time ("HH:MM"). */
  @Prop() entryUntil?: string;
  /** Settings of a configurable strategy (StrategyOptions); missing = the strategy's own rule. */
  @Prop({ type: String, enum: ['BUY', 'SELL', 'BOTH'] }) tradeSide?: 'BUY' | 'SELL' | 'BOTH';
  @Prop() maxStopPercent?: number;
  @Prop() maxTradesPerDay?: number;
  @Prop() enablePullback?: boolean;
  @Prop() enableBreakaway?: boolean;
  @Prop() enableIfvg?: boolean;
  /** Target in R; 0 or missing = the strategy's own. */
  @Prop() targetR?: number;
  /** SL in index points from the entry; 0 or missing = the strategy's own. */
  @Prop() stopPoints?: number;
  /** SL trail: half sold at TP1, then the SL at the entry; missing = off. */
  @Prop() slTrail?: boolean;
  /** Set by the API from the user's role: platform staff may use paid strategies without the plan feature. */
  @Prop({ default: false }) staff!: boolean;
}
export const DeploymentSchema = SchemaFactory.createForClass(Deployment);
DeploymentSchema.index({ ownerId: 1, strategyId: 1, underlying: 1, timeframe: 1 }, { unique: true });

export type TradeMode = 'PAPER' | 'LIVE';
export type TradeStatus = 'WAITING' | 'OPEN' | 'CLOSED' | 'CANCELLED';
export type ExitReason =
  | 'TARGET' | 'STOP_LOSS' | 'BREAKEVEN' | 'TRAILING_STOP' | 'SQUARE_OFF' | 'MANUAL' | 'LATE_SQUARE_OFF' | 'EXPIRED_NO_PRICE'
  /** A strategy with its own exits closed the rest: the line that did it. */
  | 'CONVERSION' | 'BASE' | 'CLOUD'
  | 'INVALIDATED' | 'MISSED' | 'SESSION_END' | 'STOPPED' | 'PLAN_ENDED' | 'REVERSED'
  // Live only
  | 'DAILY_LOSS_LIMIT' | 'BROKER_STOP' | 'ORDER_REJECTED' | 'NOT_FILLED' | 'LIVE_BLOCKED' | 'NO_POSITION';

/** What a live order is for. STOP: the protective stop kept at the broker while the option is held. */
export type LiveOrderRole = 'ENTRY' | 'STOP' | 'T1' | 'EXIT';
/** SENDING: saved, the broker has not answered yet. LOST: the broker never got it. */
export type LiveOrderStatus = 'SENDING' | 'OPEN' | 'PARTIAL' | 'FILLED' | 'CANCELLED' | 'REJECTED' | 'LOST';

/** One order sent to the broker for a live trade. Saved before it is sent, so a restart can find it by `tag`. */
export interface LiveOrder {
  role: LiveOrderRole;
  tag: string;
  orderId?: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  price: number;
  trigger?: number;
  status: LiveOrderStatus;
  filled: number;
  averagePrice: number;
  message?: string;
  sentAt: Date;
  checkedAt?: Date;
  cancelAsked?: boolean;
  /** The option, to use a price range the broker named only for the same one. */
  optionId?: string;
  /** The broker answered with an error that would only come back (login, access, input): it is not sent again. */
  noRetry?: boolean;
}

/**
 * The live part of a trade. ENTERING: the buy order is working. HOLDING: the option is held, with a stop at the broker.
 * EXITING: selling `exitQuantity` (half at the first target, or all) for `exitReason`.
 */
export type LiveStep = 'ENTERING' | 'HOLDING' | 'EXITING';

export interface PartSale {
  part: string;
  at: Date;
  quantity: number;
  price: number;
}

/** One setup and, when the index triggers it, the option bought for it. */
@Schema({ collection: 'trades', timestamps: true })
export class Trade {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) deploymentId!: string;
  @Prop({ type: String, default: 'PAPER', enum: ['PAPER', 'LIVE'] }) mode!: TradeMode;
  @Prop({ required: true }) brokerId!: string;
  @Prop({ required: true }) strategyId!: string;
  @Prop({ required: true }) underlying!: string;
  @Prop({ required: true }) timeframe!: number;
  @Prop({ type: String, required: true, enum: ['BUY', 'SELL'] }) side!: 'BUY' | 'SELL';
  @Prop({ required: true }) tradingDay!: string;
  @Prop({ required: true }) barTime!: number;
  @Prop({ type: String, required: true, enum: ['WAITING', 'OPEN', 'CLOSED', 'CANCELLED'] }) status!: TradeStatus;

  /** STOP: enter when the index breaks through the entry. LIMIT: when it comes back to it. MARKET: at once. */
  @Prop({ type: String, default: 'STOP', enum: ENTRY_TYPES }) entryType!: EntryType;
  /** Index levels. */
  @Prop({ required: true }) spotEntry!: number;
  @Prop({ required: true }) spotStop!: number;
  /** Only with an SL chosen by the user: the strategy's own SL, which cancels the setup while it waits. */
  @Prop() spotCancel?: number;
  /** Only for strategies that sell half first; the stop is then moved to the entry. */
  @Prop() spotTarget1?: number;
  /** Missing when the strategy has its own exits. */
  @Prop() spotTarget?: number;

  /** The option, set when the index reaches the entry. */
  @Prop() optionSegment?: string;
  @Prop() optionId?: string;
  @Prop() optionSymbol?: string;
  @Prop() optionType?: string;
  @Prop() strike?: number;
  @Prop() expiry?: string;
  @Prop({ required: true }) lots!: number;
  @Prop() quantity?: number;
  @Prop() spotAtEntry?: number;
  @Prop() entryPrice?: number;
  @Prop() entryAt?: Date;
  @Prop() lastPrice?: number;
  /** Best option price since the entry (kept with $max at every price), for the HIGH points and P&L. */
  @Prop() premiumHigh?: number;
  /** Index price at the last update of an open trade, for the page's SL-to-target bar. */
  @Prop() lastSpot?: number;
  @Prop({ default: false }) target1Done!: boolean;
  @Prop() target1At?: Date;
  /** Sold at the first target. `quantity` stays the bought total. */
  @Prop() target1Quantity?: number;
  @Prop() target1Price?: number;
  /**
   * Strategies with their own exits (part-exits.ts): start of the last candle read, the parts it says to sell, the
   * lines that candle was beyond, the reason to sell the rest, and the sales made. Their total and average are also in target1Quantity and
   * target1Price, so profit and charges are counted as with TP1; target1Done stays false (the stop does not move).
   */
  @Prop() partsReadTo?: number;
  @Prop({ type: [String], default: undefined }) partsDue?: string[];
  @Prop({ type: [String], default: undefined }) partsBroken?: string[];
  @Prop() partExit?: string;
  @Prop({ type: [Object], default: undefined }) partSales?: PartSale[];
  @Prop() spotAtExit?: number;
  @Prop() exitPrice?: number;
  @Prop() exitAt?: Date;
  @Prop() exitReason?: string;
  /** Rupees, before brokerage and taxes. */
  @Prop() pnl?: number;
  @Prop({ default: false }) exitRequested!: boolean;
  /** With exitRequested: the strategy turned to the other side, so the exit is REVERSED, not MANUAL. */
  @Prop() reversed?: boolean;
  /** The strategy's trailing settings when the setup was made, and the trailing stop as it moved (index level). */
  @Prop() trailStartR?: number;
  @Prop() trailDistanceR?: number;
  @Prop() trailRemoveTarget?: boolean;
  @Prop() trailStop?: number;

  /** Live only. */
  @Prop({ type: String, enum: ['ENTERING', 'HOLDING', 'EXITING'] }) liveStep?: LiveStep;
  @Prop({ type: [Object], default: undefined }) orders?: LiveOrder[];
  /** Quantity held at the broker now. */
  @Prop() openQuantity?: number;
  @Prop() lotSize?: number;
  @Prop() exitQuantity?: number;
  /**
   * The exit being made: T1 sells half, PART the parts that are due (both until `exitQuantity` is sold in all), anything else
   * sells all.
   */
  @Prop() pendingExit?: string;
  /** Index distance from entry to the strategy's stop when the option was bought, for the broker stop. */
  @Prop() riskPoints?: number;
  /** The last problem with the broker's orders, shown on the page. */
  @Prop() liveError?: string;
}
export const TradeSchema = SchemaFactory.createForClass(Trade);
TradeSchema.index({ deploymentId: 1, barTime: 1 }, { unique: true });
TradeSchema.index({ ownerId: 1, status: 1, createdAt: -1 });
TradeSchema.index({ tradingDay: 1, status: 1 });

export type BrokerAccountDocument = HydratedDocument<BrokerAccount>;
export type DeploymentDocument = HydratedDocument<Deployment>;
export type TradeDocument = HydratedDocument<Trade>;
