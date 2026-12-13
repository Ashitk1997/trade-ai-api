import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';

export const BACKTEST_JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type BacktestJobStatus = (typeof BACKTEST_JOB_STATUSES)[number];

export type BacktestJobDocument = HydratedDocument<BacktestJob>;

/** One asynchronous strategy backtest. The input is the same body as POST /strategies/backtest-report. */
@Schema({ collection: 'backtestJobs', timestamps: true })
export class BacktestJob {
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: SchemaTypes.Mixed, required: true })
  input!: Record<string, unknown>;

  @Prop({ type: String, required: true, enum: BACKTEST_JOB_STATUSES, default: 'queued' })
  status!: BacktestJobStatus;

  @Prop({ default: 0 })
  attempts!: number;

  /** Process that claimed the job; with heartbeatAt, lets another worker recover a dead run. */
  @Prop({ maxlength: 120 })
  workerId?: string;

  @Prop()
  heartbeatAt?: Date;

  @Prop()
  startedAt?: Date;

  @Prop()
  finishedAt?: Date;

  /** Full report (same shape as the synchronous endpoint), unless it was too large to store. */
  @Prop({ type: SchemaTypes.Mixed })
  result?: unknown;

  @Prop({ type: SchemaTypes.Mixed })
  summary?: unknown;

  @Prop({ default: false })
  resultTruncated!: boolean;

  /** Where the data came from: symbol, timeframe, range, history provider (MT5 terminal or public). */
  @Prop({ type: SchemaTypes.Mixed })
  provenance?: Record<string, unknown>;

  @Prop({ maxlength: 500 })
  error?: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export const BacktestJobSchema = SchemaFactory.createForClass(BacktestJob);
BacktestJobSchema.index({ status: 1, createdAt: 1 });
BacktestJobSchema.index({ ownerId: 1, createdAt: -1 });
