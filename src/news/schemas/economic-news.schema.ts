import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import type { EconomicEventStatus, NewsImportance } from '../news-provider.types';

export type EconomicNewsDocument = HydratedDocument<EconomicNews>;

@Schema({ collection: 'economic_news', timestamps: true })
export class EconomicNews {
  @Prop({ required: true, unique: true, index: true })
  eventId!: string;

  @Prop({ required: true })
  event!: string;

  @Prop({ required: true, index: true })
  country!: string;

  @Prop({ required: true, index: true })
  currency!: string;

  @Prop({ type: Date, required: true, index: true })
  dateUtc!: Date;

  @Prop({ type: String, required: true, enum: ['HIGH', 'MEDIUM', 'LOW'], index: true })
  importance!: NewsImportance;

  @Prop({ type: String, default: null })
  actual!: string | null;

  @Prop({ type: String, default: null })
  forecast!: string | null;

  @Prop({ type: String, default: null })
  previous!: string | null;

  @Prop({ type: String, default: null })
  revisedPrevious!: string | null;

  @Prop({ type: String, required: true, enum: ['UPCOMING', 'RELEASED', 'REVISED'] })
  status!: EconomicEventStatus;

  @Prop({ required: true })
  source!: string;

  @Prop({ type: Date, required: true })
  lastUpdated!: Date;

  @Prop({ type: String, default: 'DEFAULT_HIGH' })
  eventTypeKey!: string;
}

export const EconomicNewsSchema = SchemaFactory.createForClass(EconomicNews);
EconomicNewsSchema.index({ dateUtc: 1, importance: 1 });