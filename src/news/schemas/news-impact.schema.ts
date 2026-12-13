import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import type { GoldDirection } from '../news-impact.types';

export type NewsImpactDocument = HydratedDocument<NewsImpact>;

const componentScoreSchema = {
  key: { type: String, required: true },
  available: { type: Boolean, required: true },
  weight: { type: Number, required: true },
  score: { type: Number, required: true },
  bias: { type: String, required: true },
  note: { type: String, required: true },
};

@Schema({ collection: 'news_impacts', timestamps: { createdAt: true, updatedAt: true } })
export class NewsImpact {
  @Prop({ required: true, unique: true, index: true })
  eventId!: string;

  @Prop({ required: true, index: true })
  goldDirection!: GoldDirection;

  @Prop({ required: true })
  impactStrength!: string;

  @Prop({ required: true })
  impactScore!: number;

  @Prop({ type: [componentScoreSchema], default: [] })
  componentScores!: Array<{
    key: string;
    available: boolean;
    weight: number;
    score: number;
    bias: string;
    note: string;
  }>;

  @Prop({ required: true })
  dataCompleteness!: number;

  @Prop({ required: true })
  fundamentalAnalysis!: string;

  @Prop({ required: true })
  marketConfirmation!: string;

  @Prop({ required: true })
  technicalConfirmation!: string;

  @Prop({ required: true })
  confidenceLabel!: string;

  @Prop({ type: Number })
  priceAtRelease?: number;

  @Prop({ type: Number })
  priceAfter5m?: number;

  @Prop({ type: Number })
  priceAfter15m?: number;

  @Prop({ type: Date, required: true, index: true })
  analyzedAt!: Date;

  @Prop({ type: String, index: true })
  eventTypeKey?: string;
}

export const NewsImpactSchema = SchemaFactory.createForClass(NewsImpact);
NewsImpactSchema.index({ analyzedAt: -1 });