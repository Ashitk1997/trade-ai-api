import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type RangeExecutionLogDocument = HydratedDocument<RangeExecutionLogRecord>;

@Schema({ collection: 'range_execution_logs', timestamps: true })
export class RangeExecutionLogRecord {
  @Prop({ type: Types.ObjectId, index: true })
  ownerId?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, index: true })
  accountId?: Types.ObjectId;

  @Prop({ required: true, index: true })
  symbol!: string;

  @Prop({ index: true })
  signalId?: string;

  @Prop({ required: true })
  level!: string;

  @Prop({ required: true })
  message!: string;

  @Prop({ type: Object })
  meta?: Record<string, unknown>;
}

export const RangeExecutionLogSchema = SchemaFactory.createForClass(RangeExecutionLogRecord);
RangeExecutionLogSchema.index({ symbol: 1, createdAt: -1 });
