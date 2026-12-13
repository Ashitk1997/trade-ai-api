import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { PositionSide } from '../position.types';

export type StoredPendingOrderDocument = HydratedDocument<StoredPendingOrder>;

@Schema({ timestamps: true, collection: 'pending_orders' })
export class StoredPendingOrder {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, trim: true, index: true })
  terminalId!: string;

  @Prop({ required: true, index: true })
  ticket!: number;

  @Prop({ required: true, trim: true })
  symbol!: string;

  @Prop({ required: true, enum: ['BUY', 'SELL'] })
  side!: PositionSide;

  @Prop({ required: true })
  volume!: number;

  @Prop({ required: true })
  priceOpen!: number;

  @Prop()
  stopLoss?: number;

  @Prop()
  takeProfit?: number;

  @Prop()
  orderType?: string;

  @Prop()
  comment?: string;

  @Prop({ required: true })
  lastUpdatedAt!: number;
}

export const StoredPendingOrderSchema = SchemaFactory.createForClass(StoredPendingOrder);
StoredPendingOrderSchema.index({ accountId: 1, ticket: 1 }, { unique: true });
StoredPendingOrderSchema.index({ ownerId: 1, accountId: 1 });