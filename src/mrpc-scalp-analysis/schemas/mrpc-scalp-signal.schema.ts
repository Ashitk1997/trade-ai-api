import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type MrpcScalpSignalDocument = HydratedDocument<MrpcScalpSignalRecord>;

@Schema({ collection: 'mrpc_scalp_signals', timestamps: true })
export class MrpcScalpSignalRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  symbol!: string;

  @Prop({ required: true, unique: true, index: true })
  signalId!: string;

  @Prop({ required: true, enum: ['BUY', 'SELL', 'NO_TRADE'] })
  side!: 'BUY' | 'SELL' | 'NO_TRADE';

  @Prop({
    required: true,
    enum: ['NEW', 'CONFIRMED', 'ACTIVE', 'TP1_HIT', 'TP2_HIT', 'TP3_HIT', 'SL_HIT', 'INVALIDATED', 'EXPIRED'],
    default: 'NEW',
  })
  lifecycle!: string;

  @Prop({ type: Object, required: true })
  payload!: Record<string, unknown>;

  @Prop()
  setupKey?: string;

  @Prop()
  confidence?: number;
}

export const MrpcScalpSignalSchema = SchemaFactory.createForClass(MrpcScalpSignalRecord);
MrpcScalpSignalSchema.index({ ownerId: 1, symbol: 1, createdAt: -1 });