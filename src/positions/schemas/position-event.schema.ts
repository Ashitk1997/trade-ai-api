import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { InternalPositionEventType } from '../position.types';

export type StoredPositionEventDocument = HydratedDocument<StoredPositionEvent>;

@Schema({ timestamps: true, collection: 'position_events' })
export class StoredPositionEvent {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, trim: true })
  terminalId!: string;

  @Prop({ index: true })
  ticket?: number;

  @Prop({ required: true, enum: [
    'POSITION_OPENED',
    'POSITION_CLOSED',
    'POSITION_MODIFIED',
    'POSITION_PARTIALLY_CLOSED',
    'POSITION_PROFIT_UPDATED',
    'PENDING_ORDER_CREATED',
    'PENDING_ORDER_MODIFIED',
    'PENDING_ORDER_CANCELLED',
    'PENDING_ORDER_FILLED',
  ] })
  eventType!: InternalPositionEventType;

  @Prop({ required: true, trim: true, unique: true })
  dedupeKey!: string;

  @Prop({ required: true, trim: true })
  sourceStream!: string;

  @Prop({ type: Object })
  payload?: Record<string, unknown>;
}

export const StoredPositionEventSchema = SchemaFactory.createForClass(StoredPositionEvent);
StoredPositionEventSchema.index({ accountId: 1, createdAt: -1 });
StoredPositionEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });