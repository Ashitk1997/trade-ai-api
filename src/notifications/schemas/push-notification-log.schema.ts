import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import type { NotificationKind, NotificationSource } from '../notification.types';

export type PushNotificationLogDocument = HydratedDocument<PushNotificationLog>;

@Schema({ collection: 'push_notification_logs', timestamps: true })
export class PushNotificationLog {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, enum: ['error', 'warn', 'info', 'success'] })
  kind!: NotificationKind;

  @Prop({ required: true })
  source!: NotificationSource;

  @Prop({ required: true })
  title!: string;

  @Prop({ required: true })
  body!: string;

  @Prop()
  href?: string;

  @Prop()
  dedupKey?: string;
}

export const PushNotificationLogSchema = SchemaFactory.createForClass(PushNotificationLog);
PushNotificationLogSchema.index({ ownerId: 1, createdAt: -1 });
PushNotificationLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 14 * 24 * 60 * 60 });