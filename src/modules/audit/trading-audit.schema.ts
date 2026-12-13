import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';

export type TradingAuditLogDocument = HydratedDocument<TradingAuditLog>;

/** Append-only record of customer/admin trading and automation-setting actions made through the API. */
@Schema({ collection: 'tradingAuditLogs', timestamps: { createdAt: true, updatedAt: false } })
export class TradingAuditLog {
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  actorId!: Types.ObjectId;

  @Prop({ maxlength: 20 })
  actorRole?: string;

  /** e.g. "POST /brokers/accounts/:accountId/orders". */
  @Prop({ required: true, maxlength: 200 })
  action!: string;

  @Prop({ type: SchemaTypes.ObjectId })
  accountId?: Types.ObjectId;

  @Prop({ type: SchemaTypes.Mixed })
  params?: unknown;

  @Prop({ type: SchemaTypes.Mixed })
  body?: unknown;

  @Prop({ type: String, required: true, enum: ['success', 'error'] })
  outcome!: 'success' | 'error';

  @Prop()
  statusCode?: number;

  @Prop({ maxlength: 300 })
  error?: string;

  @Prop({ maxlength: 64 })
  ip?: string;

  @Prop({ maxlength: 200 })
  userAgent?: string;

  @Prop()
  durationMs?: number;

  createdAt?: Date;
}

export const TradingAuditLogSchema = SchemaFactory.createForClass(TradingAuditLog);
TradingAuditLogSchema.index({ actorId: 1, createdAt: -1 });
TradingAuditLogSchema.index({ accountId: 1, createdAt: -1 });
TradingAuditLogSchema.index({ createdAt: -1 });
