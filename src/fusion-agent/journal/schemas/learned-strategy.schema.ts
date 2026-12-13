import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ collection: 'fusion_agent_learned_strategies', timestamps: true })
export class LearnedStrategy {
  @Prop({ required: true, index: true }) ownerId: string;
  @Prop({ required: true, index: true }) name: string;
  @Prop({ type: [String], default: [] }) tags: string[];
  @Prop() description?: string;
  @Prop({ default: 1 }) occurrenceCount: number;
  @Prop({ default: true }) enabled: boolean;
}

export type LearnedStrategyDocument = HydratedDocument<LearnedStrategy>;
export const LearnedStrategySchema = SchemaFactory.createForClass(LearnedStrategy);
LearnedStrategySchema.index({ ownerId: 1, name: 1 }, { unique: true });