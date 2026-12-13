import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ collection: 'news_events', timestamps: true })
export class NewsEvent {
  @Prop({ required: true, unique: true, index: true }) fingerprint: string;
  @Prop({ required: true }) title: string;
  @Prop() source?: string;
  @Prop() url?: string;
  @Prop() publishedAt?: Date;
  @Prop({ required: true }) firstSeenAt: Date;
  @Prop() lastSeenAt?: Date;
  @Prop({ default: 0 }) sentiment: number;
  @Prop({ required: true }) impact: string;
  @Prop({ required: true }) impactScore: number;
  @Prop() impactNoteEn?: string;
  @Prop() impactNoteMr?: string;
  @Prop({ type: [String], default: [] }) symbols: string[];
  @Prop() alertSentAt?: Date;
}

export type NewsEventDocument = HydratedDocument<NewsEvent>;
export const NewsEventSchema = SchemaFactory.createForClass(NewsEvent);
NewsEventSchema.index({ publishedAt: -1 });
NewsEventSchema.index({ firstSeenAt: -1 });