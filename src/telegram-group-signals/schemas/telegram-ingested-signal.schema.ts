import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import type { TelegramIngestKind, TelegramSignalStatus } from '../telegram-group-signal.types';
import type { TelegramSignalPayloadDoc } from '../telegram-signal-db.util';

export type TelegramIngestedSignalDocument = HydratedDocument<TelegramIngestedSignal>;

@Schema({ _id: false })
export class TelegramSignalTradeExecution {
  @Prop({ type: Types.ObjectId, required: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true })
  tradeTicket!: number;

  @Prop({ default: false })
  tradePending!: boolean;

  @Prop()
  entryPrice?: number;

  @Prop()
  currentStopLoss?: number;

  @Prop()
  smartStopLoss?: number;

  @Prop()
  smartTakeProfit?: number;

  @Prop()
  smartVolume?: number;

  @Prop()
  maxFavorablePrice?: number;

  @Prop({ default: 0 })
  trailStepsApplied?: number;

  @Prop()
  trailSlLastNotifiedAt?: Date;

  @Prop()
  trailSlLastPrice?: number;

  @Prop()
  trailSlPrevPrice?: number;

  @Prop()
  tradeActiveNotifiedAt?: Date;

  @Prop()
  positionExitNotifiedAt?: Date;

  @Prop()
  tp1NotifiedAt?: Date;

  @Prop()
  tp2NotifiedAt?: Date;

  @Prop()
  tp3NotifiedAt?: Date;

  @Prop()
  lastExitKind?: string;

  @Prop({ enum: ['ACTIVE', 'WATCH_REENTRY', 'WATCH_LOSS_REENTRY', 'COMPLETE'] })
  profitProtectPhase?: 'ACTIVE' | 'WATCH_REENTRY' | 'WATCH_LOSS_REENTRY' | 'COMPLETE';

  @Prop({ default: 0 })
  profitProtectCycles?: number;

  @Prop()
  profitProtectPeakBooked?: number;

  @Prop()
  reEntryPivotPrice?: number;

  @Prop()
  profitProtectLastBookVolume?: number;

  @Prop()
  initialOpenVolume?: number;

  @Prop()
  ladderTp1ClosedAt?: Date;

  @Prop()
  ladderTp2ClosedAt?: Date;

  /** Fusion: opened with the profit protection switched off, so the broker holds the TP. Switching it on later does not change it. */
  @Prop()
  profitProtectOff?: boolean;

  /** SL trail: failed tries to close half at TP1. */
  @Prop()
  slTrailTries?: number;

  @Prop()
  slTrailTriedAt?: Date;

  /** SL trail: when the SL was moved to the entry. */
  @Prop()
  slTrailStopAt?: Date;

  /** Loss guard: fixed exit level (entry − buffer for BUY), kept across re-entries. */
  @Prop()
  lossGuardExitPrice?: number;

  /** Loss guard: the original SL; touching it ends the guard for good. */
  @Prop()
  lossGuardStopLoss?: number;

  /** Loss guard: final target; touching it while flat ends the guard. */
  @Prop()
  lossGuardTakeProfit?: number;

  /** Loss guard: original lot used for every re-entry. */
  @Prop()
  lossGuardVolume?: number;

  @Prop()
  lossGuardExitedAt?: Date;

  @Prop()
  lossGuardBackSince?: Date;

  @Prop({ default: 0 })
  lossGuardCycles?: number;

  /** Set once the guard has ended for this execution (SL/TP touched, disabled, or a failed re-entry). */
  @Prop()
  lossGuardDone?: boolean;

  @Prop()
  lossGuardLastError?: string;

  /** After a profit book closed a re-entry in full: re-enter only past this peak. */
  @Prop()
  lossGuardReentryLevel?: number;

  /** Worst price since the exit, for the AI re-entry bounce. */
  @Prop()
  lossGuardWorstSinceExit?: number;

  /** An AI re-entry: no early exit at X; the cycle ends when its own SL is hit. */
  @Prop()
  lossGuardAi?: boolean;
}

@Schema({ collection: 'telegram_ingested_signals', timestamps: true })
export class TelegramIngestedSignal {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  groupId!: string;

  @Prop({ required: true, index: true })
  messageId!: number;

  @Prop({ required: true, enum: ['live', 'history'] })
  ingestKind!: TelegramIngestKind;

  @Prop({ required: true, enum: ['RECEIVED', 'REJECTED', 'DUPLICATE', 'NOTIFIED', 'CANCELLED'] })
  status!: TelegramSignalStatus;

  @Prop({ type: [TelegramSignalTradeExecution], default: [] })
  tradeExecutions!: TelegramSignalTradeExecution[];

  @Prop()
  tradeTicket?: number;

  @Prop({ default: false })
  tradePending?: boolean;

  @Prop({ type: Types.ObjectId })
  tradeAccountId?: Types.ObjectId;

  @Prop({ type: Object, required: true })
  payload!: TelegramSignalPayloadDoc;

  @Prop()
  rejectReason?: string;

  @Prop()
  tradeExecutionError?: string;

  @Prop({ required: true })
  rawMessage!: string;
}

export const TelegramIngestedSignalSchema = SchemaFactory.createForClass(TelegramIngestedSignal);
TelegramIngestedSignalSchema.index(
  { ownerId: 1, groupId: 1, messageId: 1 },
  { unique: true },
);