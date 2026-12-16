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
  @Prop({ default: '' }) lastError!: string;
}
export const BrokerAccountSchema = SchemaFactory.createForClass(BrokerAccount);
BrokerAccountSchema.index({ ownerId: 1 }, { unique: true });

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
}
export const DeploymentSchema = SchemaFactory.createForClass(Deployment);
DeploymentSchema.index({ ownerId: 1, strategyId: 1, underlying: 1, timeframe: 1 }, { unique: true });

export type TradeStatus = 'WAITING' | 'OPEN' | 'CLOSED' | 'CANCELLED';
export type ExitReason =
  | 'TARGET' | 'STOP_LOSS' | 'SQUARE_OFF' | 'MANUAL' | 'LATE_SQUARE_OFF' | 'EXPIRED_NO_PRICE'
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

  /** Index levels. */
  @Prop({ required: true }) spotEntry!: number;
  @Prop({ required: true }) spotStop!: number;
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
  @Prop() spotAtExit?: number;
  @Prop() exitPrice?: number;
  @Prop() exitAt?: Date;
  @Prop() exitReason?: string;
  /** Rupees, before brokerage and taxes. */
  @Prop() pnl?: number;
  @Prop({ default: false }) exitRequested!: boolean;
}
export const TradeSchema = SchemaFactory.createForClass(Trade);
TradeSchema.index({ deploymentId: 1, barTime: 1 }, { unique: true });
TradeSchema.index({ ownerId: 1, status: 1, createdAt: -1 });

export type BrokerAccountDocument = HydratedDocument<BrokerAccount>;
export type DeploymentDocument = HydratedDocument<Deployment>;
export type TradeDocument = HydratedDocument<Trade>;
