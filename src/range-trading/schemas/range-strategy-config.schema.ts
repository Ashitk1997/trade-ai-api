import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type RangeStrategyConfigDocument = HydratedDocument<RangeStrategyConfigRecord>;

@Schema({ collection: 'range_strategy_configs', timestamps: true })
export class RangeStrategyConfigRecord {
  @Prop({ type: Types.ObjectId, required: true, unique: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ default: 'XAUUSD', index: true })
  symbol!: string;

  @Prop({ default: 5 })
  timeframe!: number;

  @Prop({ default: true })
  enabled!: boolean;

  @Prop({ default: 'BOTH', enum: ['PAPER', 'LIVE', 'BOTH'] })
  tradingMode!: 'PAPER' | 'LIVE' | 'BOTH';

  @Prop({ type: Object, default: {} })
  params!: Record<string, number>;
}

export const RangeStrategyConfigSchema = SchemaFactory.createForClass(RangeStrategyConfigRecord);
