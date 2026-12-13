import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes } from 'mongoose';
import { StrategyId } from './strategy.types';

export type StrategyDefinitionDocument = HydratedDocument<StrategyDefinitionRecord>;
export type StrategyDefinitionStatus = 'ACTIVE' | 'RETIRED';

@Schema({ timestamps: true, collection: 'strategyDefinitions' })
export class StrategyDefinitionRecord {
  @Prop({ required: true, trim: true, maxlength: 40 })
  strategyKey!: StrategyId;

  @Prop({ required: true, min: 1 })
  version!: number;

  @Prop({ required: true, trim: true, maxlength: 80 })
  name!: string;

  @Prop({ required: true, trim: true, maxlength: 400 })
  description!: string;

  @Prop({ type: SchemaTypes.Mixed, required: true })
  parameterDefaults!: Record<string, number>;

  @Prop({ type: String, enum: ['ACTIVE', 'RETIRED'], default: 'ACTIVE', required: true })
  status!: StrategyDefinitionStatus;
}

export const StrategyDefinitionSchema = SchemaFactory.createForClass(StrategyDefinitionRecord);
StrategyDefinitionSchema.index({ strategyKey: 1, version: 1 }, { unique: true });
StrategyDefinitionSchema.index({ strategyKey: 1, status: 1 });
