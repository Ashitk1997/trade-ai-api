import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';
import type { BacktestSummary, BacktestTrade, BacktestUnit, MonthRow } from './report';

export type BacktestStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED';

@Schema({ collection: 'backtests', timestamps: true })
export class Backtest {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) strategyId!: string;
  @Prop({ required: true }) underlying!: string;
  @Prop({ required: true }) timeframe!: number;
  @Prop({ required: true }) lots!: number;
  @Prop({ required: true }) slBufferPoints!: number;
  /** YYYY-MM-DD, both included. */
  @Prop({ required: true }) from!: string;
  @Prop({ required: true }) to!: string;

  @Prop({ type: String, default: 'RUPEES', enum: ['RUPEES', 'POINTS'] }) unit!: BacktestUnit;

  @Prop({ type: String, default: 'QUEUED', enum: ['QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED'] })
  status!: BacktestStatus;
  /** True while queued or running. */
  @Prop({ default: true }) active!: boolean;
  /** 0 to 100. */
  @Prop({ default: 0 }) progress!: number;
  @Prop({ default: '' }) error!: string;
  @Prop({ default: 0 }) attempts!: number;
  /** Set while running; an old value means the process died. */
  @Prop() heartbeatAt?: Date;

  /** Contract size used for every trade: today's, not the one of that time. Missing in POINTS when it could not be read. */
  @Prop() lotSize?: number;
  @Prop({ type: MongooseSchema.Types.Mixed }) summary?: BacktestSummary;
  @Prop({ type: MongooseSchema.Types.Mixed }) months?: MonthRow[];
  @Prop({ type: MongooseSchema.Types.Mixed }) trades?: BacktestTrade[];
}
export const BacktestSchema = SchemaFactory.createForClass(Backtest);
BacktestSchema.index({ ownerId: 1, createdAt: -1 });
BacktestSchema.index({ status: 1, createdAt: 1 });
// One at a time for each user: all their requests share one broker login and its rate limit.
BacktestSchema.index({ ownerId: 1 }, { unique: true, name: 'one_active_per_owner', partialFilterExpression: { active: true } });
export type BacktestDocument = HydratedDocument<Backtest>;

/** The update that ends a backtest. */
export const ended = (status: 'DONE' | 'FAILED' | 'CANCELLED', fields: Partial<Backtest> = {}) => ({
  $set: { ...fields, status, active: false },
});
