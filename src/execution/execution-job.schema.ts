import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';

export type ExecutionJobDocument = HydratedDocument<ExecutionJob>;
export type ExecutionState =
  | 'pending'
  | 'sent'
  | 'acknowledged'
  | 'filled'
  | 'rejected'
  | 'failed'
  | 'unknown'
  | 'reconciled';
export type BrokerOrderStatus = 'NOT_SENT' | 'SENT' | 'ACKNOWLEDGED' | 'FILLED' | 'REJECTED' | 'UNKNOWN';
export type ReconciliationStatus = 'NOT_REQUIRED' | 'PENDING' | 'RECONCILED' | 'UNKNOWN';

@Schema({ timestamps: true, collection: 'executionJobs' })
export class ExecutionJob {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  assignmentId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 40 })
  strategyId!: string;

  @Prop({ required: true, min: 1 })
  strategyVersion!: number;

  @Prop({ required: true, trim: true, maxlength: 80 })
  signalId!: string;

  @Prop({ required: true, trim: true, maxlength: 80 })
  executionId!: string;

  @Prop({ required: true, min: 0, default: 0 })
  magicNumber!: number;

  @Prop({ min: 1 })
  brokerTicket?: number;

  @Prop({ required: true, trim: true, maxlength: 32 })
  symbol!: string;

  @Prop({ type: String, required: true, enum: ['BUY', 'SELL'] })
  direction!: 'BUY' | 'SELL';

  @Prop({ min: 0 })
  entryPrice?: number;

  @Prop({ min: 0 })
  stopLoss?: number;

  @Prop({ min: 0 })
  takeProfit?: number;

  /** Minutes (1, 5, 15, …) or MT5 bar enums (H1=16385, H4=16388, D1=16390). */
  @Prop({ min: 1, max: 200_000 })
  timeframe?: number;

  @Prop({
    type: String,
    required: true,
    enum: ['pending', 'sent', 'acknowledged', 'filled', 'rejected', 'failed', 'unknown', 'reconciled'],
    default: 'pending',
  })
  state!: ExecutionState;

  @Prop({ type: SchemaTypes.Mixed, required: true })
  riskValidation!: {
    approved: boolean;
    reasons: string[];
    volume?: number;
    riskAmount?: number;
    orderSent: false;
  };

  @Prop({
    type: String,
    required: true,
    enum: ['NOT_SENT', 'SENT', 'ACKNOWLEDGED', 'FILLED', 'REJECTED', 'UNKNOWN'],
    default: 'NOT_SENT',
  })
  brokerOrderStatus!: BrokerOrderStatus;

  @Prop({
    type: String,
    required: true,
    enum: ['NOT_REQUIRED', 'PENDING', 'RECONCILED', 'UNKNOWN'],
    default: 'PENDING',
  })
  reconciliationStatus!: ReconciliationStatus;

  @Prop({ min: 0 })
  volume?: number;

  @Prop({ min: 0 })
  fillPrice?: number;
}

export const ExecutionJobSchema = SchemaFactory.createForClass(ExecutionJob);
ExecutionJobSchema.index({ executionId: 1 }, { unique: true });
ExecutionJobSchema.index({ accountId: 1, signalId: 1 }, { unique: true });
ExecutionJobSchema.index({ accountId: 1, state: 1 });
ExecutionJobSchema.index({ ownerId: 1, createdAt: -1 });
