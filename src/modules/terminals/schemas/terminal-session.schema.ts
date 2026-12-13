import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import type { TerminalConnectionStatus, TerminalDesiredState } from '../terminal-state';

export type TerminalSessionDocument = HydratedDocument<TerminalSession>;

/**
 * One row per broker account: the persistent MRPC terminal that keeps that account online.
 * The MRPC terminal id changes on every re-login; the row (keyed by brokerAccountId) does not.
 */
@Schema({ timestamps: true, collection: 'terminalSessions' })
export class TerminalSession {
  @Prop({ type: Types.ObjectId, required: true })
  brokerAccountId!: Types.ObjectId;

  /** The customer (users._id) who owns the broker account. */
  @Prop({ type: Types.ObjectId, required: true })
  customerId!: Types.ObjectId;

  @Prop({ trim: true, maxlength: 80 })
  mrpcTerminalId?: string;

  @Prop({ required: true, enum: ['MT4', 'MT5'] })
  platform!: 'MT4' | 'MT5';

  @Prop({ required: true, trim: true, maxlength: 120 })
  brokerName!: string;

  @Prop({ trim: true, maxlength: 180 })
  serverName?: string;

  @Prop({ required: true, trim: true, maxlength: 64 })
  accountLogin!: string;

  @Prop({
    type: String,
    required: true,
    enum: ['connecting', 'connected', 'disconnected', 'reconnecting', 'error', 'disabled'],
    default: 'disconnected',
  })
  connectionStatus!: TerminalConnectionStatus;

  /** What the customer asked for. Auto-reconnect only acts while this is `connected`. */
  @Prop({ type: String, required: true, enum: ['connected', 'disconnected'], default: 'disconnected' })
  desiredState!: TerminalDesiredState;

  @Prop({ type: Date })
  lastConnectedAt?: Date;

  @Prop({ type: Date })
  lastDisconnectedAt?: Date;

  /** Last successful health check (CheckConnect alive + connected to the MT server). */
  @Prop({ type: Date })
  lastHeartbeatAt?: Date;

  @Prop({ type: Date })
  lastCheckedAt?: Date;

  @Prop({ trim: true, maxlength: 300 })
  lastError?: string;

  @Prop({ default: 0, min: 0 })
  reconnectAttempts!: number;

  @Prop({ default: 0, min: 0 })
  consecutiveCheckFailures!: number;

  @Prop({ type: Date })
  nextReconnectAt?: Date;

  /** Process that last acted on this terminal (lease owner id), for operations visibility. */
  @Prop({ trim: true, maxlength: 120 })
  managedBy?: string;
}

export const TerminalSessionSchema = SchemaFactory.createForClass(TerminalSession);
TerminalSessionSchema.index({ brokerAccountId: 1 }, { unique: true });
TerminalSessionSchema.index({ customerId: 1, connectionStatus: 1 });
TerminalSessionSchema.index({ connectionStatus: 1, desiredState: 1, nextReconnectAt: 1 });
TerminalSessionSchema.index({ mrpcTerminalId: 1 }, { sparse: true });
