import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * sending   – written before /OrderSend; the outcome is not known yet (a crash leaves it here)
 * placed    – the broker returned a ticket
 * failed    – the broker or a pre-check rejected it; nothing was created
 * unknown   – the broker did not confirm and no order was found right away
 * recovered – the reconciler (or the immediate lookup) found the order by its comment
 * not_found – the reconciler looked repeatedly and found no matching order
 * unresolved – the broker could not be read for too long; a human must check
 */
export const TELEGRAM_ORDER_INTENT_STATES = [
  'sending',
  'placed',
  'failed',
  'unknown',
  'recovered',
  'not_found',
  'unresolved',
] as const;
export type TelegramOrderIntentState = (typeof TELEGRAM_ORDER_INTENT_STATES)[number];

export type TelegramOrderIntentDocument = HydratedDocument<TelegramOrderIntent>;

@Schema({ timestamps: true, collection: 'telegramOrderIntents' })
export class TelegramOrderIntent {
  /** `<groupId>:<messageId>:<leg>:<accountId>:<n>`; unique, so one signal can never send twice per target. */
  @Prop({ required: true, maxlength: 200 })
  intentKey!: string;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, maxlength: 80 })
  groupId!: string;

  @Prop({ required: true })
  messageId!: number;

  @Prop({ type: String, required: true, enum: ['signal', 'smart'] })
  leg!: 'signal' | 'smart';

  /** MT5 order comment, used to find the order in broker state (e.g. `TG-1234`). */
  @Prop({ required: true, maxlength: 40 })
  comment!: string;

  /** Broker symbol actually sent (after mapping). */
  @Prop({ required: true, maxlength: 32 })
  symbol!: string;

  @Prop({ type: String, required: true, enum: ['BUY', 'SELL'] })
  side!: 'BUY' | 'SELL';

  @Prop({ required: true, min: 0 })
  volume!: number;

  @Prop({ maxlength: 32 })
  orderType?: string;

  @Prop({ type: String, required: true, enum: TELEGRAM_ORDER_INTENT_STATES, default: 'sending' })
  state!: TelegramOrderIntentState;

  @Prop({ min: 1 })
  ticket?: number;

  @Prop()
  pending?: boolean;

  @Prop({ maxlength: 300 })
  error?: string;

  @Prop({ default: 0 })
  reconcileAttempts!: number;

  @Prop()
  lastReconciledAt?: Date;

  @Prop()
  resolvedAt?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const TelegramOrderIntentSchema = SchemaFactory.createForClass(TelegramOrderIntent);
TelegramOrderIntentSchema.index({ intentKey: 1 }, { unique: true });
TelegramOrderIntentSchema.index({ state: 1, createdAt: 1 });
TelegramOrderIntentSchema.index({ ownerId: 1, createdAt: -1 });
TelegramOrderIntentSchema.index({ accountId: 1, comment: 1 });
