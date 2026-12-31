import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { PositionLifecycleStatus, PositionSide } from '../position.types';

export type StoredPositionDocument = HydratedDocument<StoredPosition>;

@Schema({ timestamps: true, collection: 'positions' })
export class StoredPosition {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, trim: true, index: true })
  terminalId!: string;

  @Prop({ required: true, index: true })
  ticket!: number;

  @Prop({ index: true })
  positionId?: number;

  @Prop({ required: true, trim: true })
  symbol!: string;

  @Prop({ required: true, enum: ['BUY', 'SELL'] })
  side!: PositionSide;

  @Prop({ required: true })
  volume!: number;

  @Prop({ required: true })
  priceOpen!: number;

  @Prop()
  priceCurrent?: number;

  @Prop()
  stopLoss?: number;

  @Prop()
  takeProfit?: number;

  @Prop()
  profit?: number;

  /** Profit in the account's MT5 history after the close; `profit` is the last value seen while it was open. */
  @Prop()
  settledProfit?: number;

  @Prop()
  swap?: number;

  @Prop()
  commission?: number;

  @Prop()
  openTime?: number;

  @Prop({ required: true })
  lastUpdatedAt!: number;

  @Prop()
  comment?: string;

  @Prop()
  magicNumber?: number;

  @Prop({ trim: true })
  accountLogin?: string;

  @Prop({ type: String, enum: ['OPEN', 'CLOSED'], default: 'OPEN', required: true, index: true })
  status!: PositionLifecycleStatus;
}

export const StoredPositionSchema = SchemaFactory.createForClass(StoredPosition);
StoredPositionSchema.index({ accountId: 1, ticket: 1 }, { unique: true });
StoredPositionSchema.index({ ownerId: 1, status: 1, accountId: 1 });