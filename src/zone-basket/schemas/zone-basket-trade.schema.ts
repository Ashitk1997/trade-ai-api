import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ZoneBasketTradeDocument = HydratedDocument<ZoneBasketTradeRecord>;

@Schema({ collection: 'zone_basket_trades', timestamps: true })
export class ZoneBasketTradeRecord {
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
  plannedStopLoss?: number;

  @Prop()
  plannedTakeProfit?: number;

  @Prop()
  exitPrice?: number;

  @Prop()
  exitReason?: string;

  @Prop({ default: 'OPEN', enum: ['OPEN', 'CLOSED', 'CANCELLED'] })
  status!: 'OPEN' | 'CLOSED' | 'CANCELLED';
}

export const ZoneBasketTradeSchema = SchemaFactory.createForClass(ZoneBasketTradeRecord);
ZoneBasketTradeSchema.index({ ownerId: 1, symbol: 1, status: 1 });