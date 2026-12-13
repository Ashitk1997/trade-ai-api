import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type NewsNotificationDedupDocument = HydratedDocument<NewsNotificationDedup>;

@Schema({ collection: 'news_notification_dedup', timestamps: { createdAt: true, updatedAt: false } })
export class NewsNotificationDedup {
  @Prop({ required: true, unique: true, index: true })
  dedupKey!: string;

  @Prop({ type: String, index: true })
  eventId?: string;

  @Prop({ required: true })
  notificationType!: string;
}

export const NewsNotificationDedupSchema = SchemaFactory.createForClass(NewsNotificationDedup);