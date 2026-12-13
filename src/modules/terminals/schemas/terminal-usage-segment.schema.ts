import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TerminalUsageSegmentDocument = HydratedDocument<TerminalUsageSegment>;

/**
 * One continuous period during which an MRPC terminal id was held for a broker account.
 * Duration = (endedAt ?? lastSeenAt) − startedAt. `lastSeenAt` advances on healthy checks so a
 * crashed process cannot inflate usage beyond the last confirmation.
 *
 * This is an internal estimate. Provider billing is the source of truth (see company billing).
 */
@Schema({ timestamps: true, collection: 'terminalUsageSegments' })
export class TerminalUsageSegment {
  @Prop({ type: Types.ObjectId, required: true })
  brokerAccountId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  customerId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 80 })
  mrpcTerminalId!: string;

  @Prop({ required: true, enum: ['MT4', 'MT5'] })
  platform!: 'MT4' | 'MT5';

  @Prop({ type: Date, required: true })
  startedAt!: Date;

  @Prop({ type: Date, required: true })
  lastSeenAt!: Date;

  @Prop({ type: Date })
  endedAt?: Date;

  /** True until the segment is closed. Backs the "one open segment per account" index. */
  @Prop({ required: true, default: true })
  open!: boolean;

  @Prop({ trim: true, maxlength: 60 })
  closedReason?: string;
}

export const TerminalUsageSegmentSchema = SchemaFactory.createForClass(TerminalUsageSegment);
TerminalUsageSegmentSchema.index(
  { brokerAccountId: 1 },
  { unique: true, partialFilterExpression: { open: true }, name: 'one_open_segment_per_account' },
);
TerminalUsageSegmentSchema.index({ startedAt: 1, endedAt: 1 });
TerminalUsageSegmentSchema.index({ customerId: 1, startedAt: -1 });
TerminalUsageSegmentSchema.index({ brokerAccountId: 1, startedAt: -1 });
