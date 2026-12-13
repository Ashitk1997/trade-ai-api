import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type NotificationReadDocument = HydratedDocument<NotificationRead>;

@Schema({ collection: 'notification_reads', timestamps: true })
export class NotificationRead {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true })
  itemId!: string;

  @Prop({ type: Date, default: () => new Date() })
  readAt!: Date;
}

export const NotificationReadSchema = SchemaFactory.createForClass(NotificationRead);
NotificationReadSchema.index({ ownerId: 1, itemId: 1 }, { unique: true });