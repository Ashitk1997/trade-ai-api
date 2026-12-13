import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type NewsHistoricalSnapshotDocument = HydratedDocument<NewsHistoricalSnapshot>;

@Schema({ collection: 'news_historical_snapshots', timestamps: true })
export class NewsHistoricalSnapshot {
  @Prop({ required: true, unique: true, index: true })
  eventId!: string;

  @Prop({ required: true, index: true })
  eventName!: string;

  @Prop({ type: Date, required: true, index: true })
  eventTimestampUtc!: Date;

  @Prop({ type: String })
  forecastAtRelease!: string | null;

  @Prop({ type: String })
  previousAtRelease!: string | null;

  @Prop({ type: String })
  actualAtRelease!: string | null;

  @Prop({ type: String })
  revisedPreviousAtRelease!: string | null;

  @Prop({ type: Number })
  xauPriceBeforeRelease?: number;

  @Prop({ type: Number })
  xauPriceAfter5m?: number;

  @Prop({ type: Number })
  xauPriceAfter15m?: number;

  @Prop({ type: Number })
  xauPriceAfter30m?: number;

  @Prop({ type: Number })
  maxFavorableMove?: number;

  @Prop({ type: Number })
  maxAdverseMove?: number;

  @Prop({ type: String })
  goldDirection?: string;

  @Prop({ type: Number })
  impactScore?: number;

  @Prop({ type: Date, required: true })
  capturedAt!: Date;
}

export const NewsHistoricalSnapshotSchema = SchemaFactory.createForClass(NewsHistoricalSnapshot);