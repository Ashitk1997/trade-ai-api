import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type NewsSyncStateDocument = HydratedDocument<NewsSyncState>;

@Schema({ collection: 'news_sync_state', timestamps: true })
export class NewsSyncState {
  @Prop({ required: true, unique: true, default: 'global' })
  key!: string;

  @Prop({ type: Date })
  lastSuccessAt?: Date;

  @Prop({ type: Date })
  lastAttemptAt?: Date;

  @Prop({ type: String })
  lastError?: string;

  @Prop({ type: String })
  provider?: string;

  @Prop({ type: Number, default: 0 })
  eventsUpserted!: number;
}

export const NewsSyncStateSchema = SchemaFactory.createForClass(NewsSyncState);