import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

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
  /** Start of the newest candle already checked, so a candle is never evaluated twice. */
  @Prop({ default: 0 }) lastBarTime!: number;
  @Prop({ default: '' }) lastError!: string;
  /** Trailing stop, off when `trailDistanceR` is missing. See nextTrailStop in rules.ts. */
  @Prop() trailStartR?: number;
  @Prop() trailDistanceR?: number;
  @Prop({ default: false }) trailRemoveTarget!: boolean;
}
export const DeploymentSchema = SchemaFactory.createForClass(Deployment);
DeploymentSchema.index({ ownerId: 1, strategyId: 1, underlying: 1, timeframe: 1 }, { unique: true });

export type TradeStatus = 'WAITING' | 'OPEN' | 'CLOSED' | 'CANCELLED';
export type ExitReason =
  | 'TARGET' | 'STOP_LOSS' | 'BREAKEVEN' | 'TRAILING_STOP' | 'SQUARE_OFF' | 'MANUAL' | 'LATE_SQUARE_OFF' | 'EXPIRED_NO_PRICE'
  | 'INVALIDATED' | 'MISSED' | 'SESSION_END' | 'STOPPED' | 'PLAN_ENDED';

/** One setup and, when the index triggers it, the option bought for it. */
@Schema({ collection: 'trades', timestamps: true })
export class Trade {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) deploymentId!: string;
  @Prop({ type: String, default: 'PAPER', enum: ['PAPER'] }) mode!: 'PAPER';
  @Prop({ required: true }) brokerId!: string;
  @Prop({ required: true }) strategyId!: string;
  @Prop({ required: true }) underlying!: string;
  @Prop({ required: true }) timeframe!: number;
  @Prop({ type: String, required: true, enum: ['BUY', 'SELL'] }) side!: 'BUY' | 'SELL';
  @Prop({ required: true }) tradingDay!: string;
  @Prop({ required: true }) barTime!: number;
  @Prop({ type: String, required: true, enum: ['WAITING', 'OPEN', 'CLOSED', 'CANCELLED'] }) status!: TradeStatus;

  /** STOP: enter when the index breaks through the entry. LIMIT: when it comes back to it. */
  @Prop({ type: String, default: 'STOP', enum: ['STOP', 'LIMIT'] }) entryType!: 'STOP' | 'LIMIT';
  /** Index levels. */
  @Prop({ required: true }) spotEntry!: number;
  @Prop({ required: true }) spotStop!: number;
  /** Only for strategies that sell half first; the stop is then moved to the entry. */
  @Prop() spotTarget1?: number;
  @Prop({ required: true }) spotTarget!: number;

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
  @Prop({ default: false }) target1Done!: boolean;
  @Prop() target1At?: Date;
  /** Sold at the first target. `quantity` stays the bought total. */
  @Prop() target1Quantity?: number;
  @Prop() target1Price?: number;
  @Prop() spotAtExit?: number;
  @Prop() exitPrice?: number;
  @Prop() exitAt?: Date;
  @Prop() exitReason?: string;
  /** Rupees, before brokerage and taxes. */
  @Prop() pnl?: number;
  @Prop({ default: false }) exitRequested!: boolean;
  /** The strategy's trailing settings when the setup was made, and the trailing stop as it moved (index level). */
  @Prop() trailStartR?: number;
  @Prop() trailDistanceR?: number;
  @Prop() trailRemoveTarget?: boolean;
  @Prop() trailStop?: number;
}
export const TradeSchema = SchemaFactory.createForClass(Trade);
TradeSchema.index({ deploymentId: 1, barTime: 1 }, { unique: true });
TradeSchema.index({ ownerId: 1, status: 1, createdAt: -1 });

export type BrokerAccountDocument = HydratedDocument<BrokerAccount>;
export type DeploymentDocument = HydratedDocument<Deployment>;
export type TradeDocument = HydratedDocument<Trade>;
