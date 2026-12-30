import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Strategies the owner switched off for customers. One document, key "global". A new strategy starts on. */
@Schema({ collection: 'strategy_access', timestamps: true })
export class StrategyAccessSettings {
  @Prop({ required: true, unique: true, default: 'global' })
  key!: string;

  /** "FOREX:GOLD_SCALP", "INDIA:HAMMER". */
  @Prop({ type: [String], default: [] })
  disabled!: string[];

  @Prop()
  updatedBy?: string;
}

export const StrategyAccessSettingsSchema = SchemaFactory.createForClass(StrategyAccessSettings);
