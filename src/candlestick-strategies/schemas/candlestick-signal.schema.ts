import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  CandlestickSignalStatus,
  CandlestickStrategyId,
  CandlestickTimeframe,
  SelectedTpType,
} from '../candlestick-strategy.types';

export type CandlestickSignalDocument = HydratedDocument<CandlestickSignalRecord>;

@Schema({ collection: 'candlestick_signals', timestamps: true })
export class CandlestickSignalRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, unique: true, index: true })
  signalId!: string;

  @Prop({
    required: true,
    index: true,
    enum: [
      'BULLISH_ENGULFING',
      'MORNING_STAR',
      'HAMMER',
      'BEARISH_ENGULFING',
      'EVENING_STAR',
      'SHOOTING_STAR',
    ],
  })
  strategyId!: CandlestickStrategyId;

  @Prop({ required: true })
  strategyName!: string;

  @Prop({ required: true, index: true })
  symbol!: string;

  @Prop({ required: true, index: true })
  timeframe!: CandlestickTimeframe;

  @Prop({ required: true, enum: ['BUY', 'SELL'] })
  signalType!: 'BUY' | 'SELL';

  @Prop({
    required: true,
    index: true,
    enum: [
      'PATTERN_DETECTED',
      'WAITING_FOR_CONFIRMATION',
      'CONFIRMED',
      'WAITING_FOR_ENTRY',
      'ENTRY_TRIGGERED',
      'TP_HIT',
      'SL_HIT',
      'INVALIDATED',
      'CANCELLED',
      'EXPIRED',
    ],
  })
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

  @Prop({
    required: true,
    enum: ['RR_1_2', 'PREVIOUS_SWING_HIGH', 'PREVIOUS_SWING_LOW', 'NONE'],
  })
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

  @Prop()
  brokerOrderTicket?: number;

  @Prop()
  mt5OrderError?: string;
}

export const CandlestickSignalSchema = SchemaFactory.createForClass(CandlestickSignalRecord);
CandlestickSignalSchema.index({ ownerId: 1, strategyId: 1, signalTime: -1 });
CandlestickSignalSchema.index({ ownerId: 1, strategyId: 1, status: 1 });