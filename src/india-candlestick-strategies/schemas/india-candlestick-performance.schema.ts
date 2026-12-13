import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CandlestickStrategyId } from '../../candlestick-strategies/candlestick-strategy.types';

export type IndiaCandlestickPerformanceDocument = HydratedDocument<IndiaCandlestickPerformanceRecord>;

@Schema({ collection: 'india_candlestick_performance', timestamps: true })
export class IndiaCandlestickPerformanceRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true })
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
}

export const IndiaCandlestickPerformanceSchema = SchemaFactory.createForClass(IndiaCandlestickPerformanceRecord);
IndiaCandlestickPerformanceSchema.index({ ownerId: 1, strategyId: 1 }, { unique: true });