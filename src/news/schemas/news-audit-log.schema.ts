import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type NewsAuditLogDocument = HydratedDocument<NewsAuditLog>;

@Schema({ collection: 'news_audit_logs', timestamps: { createdAt: 'timestamp', updatedAt: false } })
export class NewsAuditLog {
  @Prop({ type: Types.ObjectId, index: true })
  ownerId?: Types.ObjectId;

  @Prop({ type: String, index: true })
  eventId?: string;

  @Prop({ required: true })
  action!: string;

  @Prop({ required: true })
  reason!: string;
}

export const NewsAuditLogSchema = SchemaFactory.createForClass(NewsAuditLog);
NewsAuditLogSchema.index({ timestamp: -1 });
NewsAuditLogSchema.index({ timestamp: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });