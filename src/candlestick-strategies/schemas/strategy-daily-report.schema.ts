import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CandlestickStrategyId } from '../candlestick-strategy.types';

export type StrategyDailyReportDocument = HydratedDocument<StrategyDailyReportRecord>;

@Schema({ collection: 'candlestick_strategy_daily_reports', timestamps: true })
export class StrategyDailyReportRecord {
  @Prop({ type: Types.ObjectId, index: true })
  ownerId?: Types.ObjectId;

  @Prop({ index: true })
  strategyId?: CandlestickStrategyId | 'COMBINED';

  @Prop({ required: true, index: true })
  reportDate!: string;

  @Prop({ type: Object, required: true })
  metrics!: Record<string, number | string | null>;

  @Prop()
  telegramMessageId?: number;

  @Prop({ default: false })
  delivered!: boolean;
}

export const StrategyDailyReportSchema = SchemaFactory.createForClass(StrategyDailyReportRecord);
StrategyDailyReportSchema.index({ ownerId: 1, strategyId: 1, reportDate: 1 }, { unique: true });