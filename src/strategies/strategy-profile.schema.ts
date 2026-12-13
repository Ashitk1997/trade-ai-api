import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { STRATEGY_IDS, StrategyId } from '../strategies/strategy.types';

export type StrategyProfileDocument = HydratedDocument<StrategyProfile>;

@Schema({ timestamps: true, collection: 'strategyProfiles' })
export class StrategyProfile {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 80 })
  name!: string;

  @Prop({ type: String, required: true, enum: STRATEGY_IDS })
  strategyId!: StrategyId;

  @Prop({ required: true, trim: true, maxlength: 32 })
  symbol!: string;

  @Prop({ required: true, min: 0.01, max: 100 })
  volume!: number;

  @Prop({ type: SchemaTypes.Mixed, default: {} })
  params!: Record<string, number>;

  /** Minutes (5, 15, …) or MT5 bar enums (e.g. H1=16385, D1=16390). */
  @Prop({ min: 1, max: 200_000, default: 5 })
  timeframe!: number;

  @Prop({ type: Types.ObjectId, index: true })
  accountId?: Types.ObjectId;
}

export const StrategyProfileSchema = SchemaFactory.createForClass(StrategyProfile);
StrategyProfileSchema.index({ ownerId: 1, name: 1 }, { unique: true });
