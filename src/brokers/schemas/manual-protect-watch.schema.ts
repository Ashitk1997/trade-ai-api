import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ManualProtectWatchDocument = HydratedDocument<ManualProtectWatch>;

@Schema({ timestamps: true, collection: 'manualProtectWatches' })
export class ManualProtectWatch {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  ticket!: number;

  @Prop({ required: true, trim: true, maxlength: 32 })
  symbol!: string;

  @Prop({ required: true, enum: ['BUY', 'SELL'] })
  side!: 'BUY' | 'SELL';

  @Prop({ required: true })
  entryPrice!: number;

  @Prop()
  stopLoss?: number;

  @Prop()
  takeProfit?: number;

  @Prop({ default: 'ACTIVE', enum: ['ACTIVE', 'WATCH_REENTRY', 'WATCH_LOSS_REENTRY', 'COMPLETE'] })
  profitProtectPhase!: 'ACTIVE' | 'WATCH_REENTRY' | 'WATCH_LOSS_REENTRY' | 'COMPLETE';

  @Prop()
  maxFavorablePrice?: number;

  @Prop()
  profitProtectPeakBooked?: number;

  @Prop()
  profitProtectLastBookVolume?: number;

  @Prop({ default: 0 })
  profitProtectCycles!: number;

  @Prop()
  reEntryPivotPrice?: number;

  @Prop()
  initialOpenVolume?: number;

  /**
   * Loss guard (early exit + re-entry). While WATCH_LOSS_REENTRY the position is closed and `ticket` is the
   * closed ticket; the row is kept (not swept with closed tickets) until it re-enters or ends.
   */
  @Prop()
  lossGuardExitPrice?: number;

  @Prop()
  lossGuardStopLoss?: number;

  @Prop()
  lossGuardTakeProfit?: number;

  @Prop()
  lossGuardVolume?: number;

  @Prop()
  lossGuardExitedAt?: Date;

  @Prop()
  lossGuardBackSince?: Date;

  @Prop({ default: 0 })
  lossGuardCycles!: number;

  @Prop()
  lossGuardDone?: boolean;

  /** Set on a loss-guard re-entry row so the closed-ticket sweep gives the broker time to list it. */
  @Prop()
  lossGuardReenteredAt?: Date;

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

export const ManualProtectWatchSchema = SchemaFactory.createForClass(ManualProtectWatch);
ManualProtectWatchSchema.index({ ownerId: 1, accountId: 1, ticket: 1 }, { unique: true });