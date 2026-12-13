import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type CandlePatternTradeDocument = HydratedDocument<CandlePatternTradeRecord>;

@Schema({ collection: 'candle_pattern_trades', timestamps: true })
export class CandlePatternTradeRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  symbol!: string;

  @Prop({ required: true })
  signalId!: string;

  @Prop({ required: true })
  zoneId!: string;

  @Prop({ required: true, enum: ['BUY', 'SELL'] })
  side!: 'BUY' | 'SELL';

  @Prop({ required: true })
  volume!: number;

  @Prop({ required: true, enum: ['PAPER', 'LIVE'] })
  mode!: 'PAPER' | 'LIVE';

  @Prop({ index: true })
  ticket?: number;

  @Prop()
  entryPrice?: number;

  @Prop()
  exitPrice?: number;

  @Prop()
  exitReason?: string;

  @Prop({ default: 'OPEN', enum: ['OPEN', 'CLOSED', 'CANCELLED'] })
  status!: 'OPEN' | 'CLOSED' | 'CANCELLED';
}

export const CandlePatternTradeSchema = SchemaFactory.createForClass(CandlePatternTradeRecord);
CandlePatternTradeSchema.index({ ownerId: 1, status: 1 });