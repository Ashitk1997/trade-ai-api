import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type RangeSignalDocument = HydratedDocument<RangeSignalRecord>;

@Schema({ collection: 'range_signals', timestamps: true })
export class RangeSignalRecord {
  @Prop({ type: Types.ObjectId, index: true })
  ownerId?: Types.ObjectId;

  @Prop({ required: true, index: true })
  symbol!: string;

  @Prop({ required: true, unique: true, index: true })
  signalId!: string;

  @Prop({ required: true, index: true })
  zoneId!: string;

  @Prop({ required: true, enum: ['BUY', 'SELL'] })
  side!: 'BUY' | 'SELL';

  @Prop({ required: true, enum: ['RANGE', 'BREAKOUT'] })
  kind!: 'RANGE' | 'BREAKOUT';

  @Prop({ required: true })
  signalTime!: number;

  @Prop({ required: true })
  entryTime!: number;

  @Prop({ required: true })
  entryPrice!: number;

  @Prop({ required: true })
  stopLoss!: number;

  @Prop({ required: true })
  takeProfit!: number;

  @Prop()
  reason?: string;

  @Prop({ default: false })
  executed?: boolean;
}

export const RangeSignalSchema = SchemaFactory.createForClass(RangeSignalRecord);
RangeSignalSchema.index({ symbol: 1, signalTime: -1 });
