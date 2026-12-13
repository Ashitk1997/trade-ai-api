import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CandlestickStrategyId } from '../candlestick-strategy.types';

export type StrategyPerformanceDocument = HydratedDocument<StrategyPerformanceRecord>;

@Schema({ collection: 'candlestick_strategy_performance', timestamps: true })
export class StrategyPerformanceRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  strategyId!: CandlestickStrategyId;

  @Prop({ default: 0 })
  totalSignals!: number;

  @Prop({ default: 0 })
  totalTrades!: number;

  @Prop({ default: 0 })
  wins!: number;

  @Prop({ default: 0 })
  losses!: number;

  @Prop({ default: 0 })
  tpHits!: number;

  @Prop({ default: 0 })
  slHits!: number;

  @Prop({ default: 0 })
  netPnlPoints!: number;

  @Prop({ type: Object, default: {} })
  extra!: Record<string, number>;
}

export const StrategyPerformanceSchema = SchemaFactory.createForClass(StrategyPerformanceRecord);
StrategyPerformanceSchema.index({ ownerId: 1, strategyId: 1 }, { unique: true });