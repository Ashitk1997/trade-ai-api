import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  CandlestickSignalStatus,
  CandlestickStrategyId,
  CandlestickTimeframe,
  SelectedTpType,
} from '../../candlestick-strategies/candlestick-strategy.types';

export type IndiaCandlestickSignalDocument = HydratedDocument<IndiaCandlestickSignalRecord>;

@Schema({ collection: 'india_candlestick_signals', timestamps: true })
export class IndiaCandlestickSignalRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, unique: true, index: true })
  signalId!: string;

  @Prop({ required: true, index: true })
  strategyId!: CandlestickStrategyId;

  @Prop({ required: true })
  strategyName!: string;

  @Prop({ required: true })
  instrumentKey!: string;

  @Prop({ required: true, index: true })
  symbol!: string;

  @Prop({ required: true, index: true })
  timeframe!: CandlestickTimeframe;

  @Prop({ required: true, enum: ['BUY', 'SELL'] })
  signalType!: 'BUY' | 'SELL';

  @Prop({ required: true, index: true })
  status!: CandlestickSignalStatus;

  @Prop({ required: true, enum: ['BREAKOUT', 'RETEST'] })
  entryType!: 'BREAKOUT' | 'RETEST';

  @Prop({ required: true })
  entryPrice!: number;

  @Prop({ required: true })
  patternHigh!: number;

  @Prop({ required: true })
  patternLow!: number;

  @Prop({ required: true })
  stopLoss!: number;

  @Prop({ required: true })
  slBufferPips!: number;

  @Prop({ required: true })
  pipSize!: number;

  @Prop({ required: true })
  riskDistance!: number;

  @Prop({ required: true })
  rrTarget!: number;

  @Prop({ type: Number })
  swingTarget?: number;

  @Prop({ required: true })
  finalTakeProfit!: number;

  @Prop({ required: true })
  selectedTpType!: SelectedTpType;

  @Prop({ type: Number })
  actualRiskReward?: number;

  @Prop({ required: true, index: true })
  signalTime!: number;

  @Prop({ required: true })
  candleCloseTime!: number;

  @Prop({ type: [Number], default: [] })
  patternBarIndices!: number[];

  @Prop({ type: Object, default: {} })
  notificationFlags!: Record<string, boolean>;

  @Prop()
  exitPrice?: number;

  @Prop()
  closedAt?: number;

  @Prop()
  netPnlPoints?: number;
}

export const IndiaCandlestickSignalSchema = SchemaFactory.createForClass(IndiaCandlestickSignalRecord);
IndiaCandlestickSignalSchema.index({ ownerId: 1, strategyId: 1, signalTime: -1 });