import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';
import type { StrategyOptions } from '../strategy/strategy.types';
import type { BacktestSummary, BacktestTrade, BacktestUnit, MonthRow } from './report';

export type BacktestStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED';

/** One strategy on one index. The results are added when the backtest is done. */
export interface BacktestItem extends StrategyOptions {
  strategyId: string;
  underlying: string;
  timeframe: number;
  slBufferPoints: number;
  /** Trailing stop, as on a live strategy. */
  trailStartR?: number;
  trailDistanceR?: number;
  trailRemoveTarget?: boolean;
  /** Contract size used for every trade: today's, not the one of that time. Missing in POINTS when it could not be read. */
  lotSize?: number;
  summary?: BacktestSummary;
  months?: MonthRow[];
}

/** One run: every chosen strategy on every chosen index, over the same dates. */
@Schema({ collection: 'backtests', timestamps: true })
export class Backtest {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ type: MongooseSchema.Types.Mixed }) items?: BacktestItem[];
  @Prop({ required: true }) lots!: number;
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

  /** All items together, as if they had traded at the same time. */
  @Prop({ type: MongooseSchema.Types.Mixed }) summary?: BacktestSummary;
  @Prop({ type: MongooseSchema.Types.Mixed }) months?: MonthRow[];

  /** Only in backtests from before a run could have several items: they had one, stored here. */
  @Prop() strategyId?: string;
  @Prop() underlying?: string;
  @Prop() timeframe?: number;
  @Prop() slBufferPoints?: number;
  @Prop() lotSize?: number;
  @Prop({ type: MongooseSchema.Types.Mixed }) trades?: BacktestTrade[];
}
export const BacktestSchema = SchemaFactory.createForClass(Backtest);
BacktestSchema.index({ ownerId: 1, createdAt: -1 });
BacktestSchema.index({ status: 1, createdAt: 1 });
// One at a time for each user: all their requests share one broker login and its rate limit.
BacktestSchema.index({ ownerId: 1 }, { unique: true, name: 'one_active_per_owner', partialFilterExpression: { active: true } });
export type BacktestDocument = HydratedDocument<Backtest>;

/** The trades of one item, apart from the backtest because all of them together can pass MongoDB's document limit. */
@Schema({ collection: 'backtest_trades' })
export class BacktestTrades {
  @Prop({ required: true }) backtestId!: string;
  /** Position in `items`. */
  @Prop({ required: true }) item!: number;
  @Prop({ type: MongooseSchema.Types.Mixed, required: true }) trades!: BacktestTrade[];
}
export const BacktestTradesSchema = SchemaFactory.createForClass(BacktestTrades);
BacktestTradesSchema.index({ backtestId: 1, item: 1 }, { unique: true });

/** The items of any backtest, also of an old one. */
export function itemsOf(row: Backtest): BacktestItem[] {
  if (row.items?.length) return row.items;
  return [{
    strategyId: row.strategyId!, underlying: row.underlying!, timeframe: row.timeframe!, slBufferPoints: row.slBufferPoints!,
    lotSize: row.lotSize, summary: row.summary, months: row.months,
  }];
}

/** The update that ends a backtest. */
export const ended = (status: 'DONE' | 'FAILED' | 'CANCELLED', fields: Partial<Backtest> = {}) => ({
  $set: { ...fields, status, active: false },
});
