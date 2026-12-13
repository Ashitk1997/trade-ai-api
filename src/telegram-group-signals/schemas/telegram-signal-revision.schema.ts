import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TelegramSignalRevisionDocument = HydratedDocument<TelegramSignalRevision>;

/**
 * Append-only history of edits to monitored Telegram messages. The original ingest record in
 * `telegram_ingested_signals` is never rewritten by an edit; this collection preserves every version.
 * Edits are recorded and the customer is notified. They never place or close orders. Only when
 * TELEGRAM_EDIT_APPLY is on AND the customer opted in, a stop-loss/target edit may modify open
 * positions under strict rules (see telegram-signal-edit-apply.util.ts); results go in applyResults.
 */
@Schema({ collection: 'telegram_signal_revisions', timestamps: true })
export class TelegramSignalRevision {
  @Prop({ type: Types.ObjectId, required: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true })
  groupId!: string;

  @Prop({ required: true })
  messageId!: number;

  @Prop({ required: true })
  sourceMessageKey!: string;

  /** Telegram edit_date (unix seconds). Repeated deliveries of the same edit share it. */
  @Prop({ required: true })
  editDate!: number;

  @Prop({ required: true })
  rawMessage!: string;

  @Prop({ type: Types.ObjectId })
  originalSignalId?: Types.ObjectId;

  @Prop()
  originalStatus?: string;

  /** Orders were already placed from the original version. */
  @Prop({ default: false })
  executedBefore!: boolean;

  @Prop({ type: Object })
  parsed?: Record<string, unknown>;

  @Prop()
  parseError?: string;

  @Prop({ type: [String], default: [] })
  changes!: string[];

  @Prop({ required: true })
  classification!: string;

  /** Per-position outcome when the edit was applied (opt-in). Empty when nothing was attempted. */
  @Prop({ type: [Object], default: undefined })
  applyResults?: Array<Record<string, unknown>>;
}

export const TelegramSignalRevisionSchema = SchemaFactory.createForClass(TelegramSignalRevision);
TelegramSignalRevisionSchema.index({ ownerId: 1, groupId: 1, messageId: 1, editDate: 1 }, { unique: true });
TelegramSignalRevisionSchema.index({ ownerId: 1, createdAt: -1 });
TelegramSignalRevisionSchema.index({ ownerId: 1, sourceMessageKey: 1 });
