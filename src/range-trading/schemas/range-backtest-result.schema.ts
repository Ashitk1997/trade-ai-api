import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type RangeBacktestResultDocument = HydratedDocument<RangeBacktestResultRecord>;

@Schema({ collection: 'range_backtest_results', timestamps: true })
export class RangeBacktestResultRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true })
  symbol!: string;

  @Prop({ required: true })
  timeframe!: number;

  @Prop({ type: Object, required: true })
  report!: Record<string, unknown>;

  @Prop()
  fromTime?: number;

  @Prop()
  toTime?: number;

  @Prop()
  barsUsed?: number;
}

export const RangeBacktestResultSchema = SchemaFactory.createForClass(RangeBacktestResultRecord);
RangeBacktestResultSchema.index({ ownerId: 1, createdAt: -1 });
