import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type PushDedupDocument = HydratedDocument<PushDedup>;

@Schema({ collection: 'push_notification_dedup', timestamps: true })
export class PushDedup {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true })
  dedupKey!: string;
}

export const PushDedupSchema = SchemaFactory.createForClass(PushDedup);
PushDedupSchema.index({ ownerId: 1, dedupKey: 1 }, { unique: true });
PushDedupSchema.index({ createdAt: 1 }, { expireAfterSeconds: 14 * 24 * 60 * 60 });