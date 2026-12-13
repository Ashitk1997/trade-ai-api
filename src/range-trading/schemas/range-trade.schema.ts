import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type RangeTradeDocument = HydratedDocument<RangeTradeRecord>;

@Schema({ collection: 'range_trades', timestamps: true })
export class RangeTradeRecord {
  @Prop({ type: Types.ObjectId, index: true })
  ownerId?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, index: true })
  accountId?: Types.ObjectId;

  @Prop({ required: true, index: true })
  symbol!: string;

  @Prop({ required: true, index: true })
  signalId!: string;

  @Prop({ required: true, index: true })
  zoneId!: string;

  @Prop({ required: true, enum: ['BUY', 'SELL'] })
  side!: 'BUY' | 'SELL';

  @Prop({ required: true })
  volume!: number;

  @Prop({ required: true, enum: ['PAPER', 'LIVE'] })
  mode!: 'PAPER' | 'LIVE';

  @Prop()
  ticket?: number;

  @Prop()
  entryPrice?: number;

  @Prop()
  exitPrice?: number;

  @Prop()
  points?: number;

  @Prop({ default: 'OPEN', enum: ['OPEN', 'CLOSED', 'CANCELLED'] })
  status!: 'OPEN' | 'CLOSED' | 'CANCELLED';
}

export const RangeTradeSchema = SchemaFactory.createForClass(RangeTradeRecord);
RangeTradeSchema.index({ symbol: 1, status: 1, createdAt: -1 });
