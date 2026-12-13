import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TelegramMonitoredGroupDocument = HydratedDocument<TelegramMonitoredGroup>;

@Schema({ collection: 'telegram_monitored_groups', timestamps: true })
export class TelegramMonitoredGroup {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  chatId!: string;

  @Prop({ required: true })
  title!: string;

  @Prop({ default: false })
  enabled!: boolean;

  /** User created this chat (Telegram `creator` flag) — eligible forward destination. */
  @Prop({ default: false })
  isOwnGroup!: boolean;

  @Prop({ default: 100, min: 1, max: 500 })
  historyImportLimit!: number;

  @Prop()
  lastHistoryImportAt?: Date;
}

export const TelegramMonitoredGroupSchema = SchemaFactory.createForClass(TelegramMonitoredGroup);
TelegramMonitoredGroupSchema.index({ ownerId: 1, chatId: 1 }, { unique: true });