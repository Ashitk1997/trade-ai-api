import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TradeJournalDocument = HydratedDocument<TradeJournal>;
export type TradeExitReason =
  | 'SL'
  | 'TP1'
  | 'TP2'
  | 'PROFIT_PROTECT'
  | 'PROFIT_PROTECT_FULL'
  | 'OPPOSITE'
  | 'LOSS_GUARD'
  | 'MONEY'
  | 'OTHER'
  | 'OPEN';

@Schema({ timestamps: true, collection: 'tradeJournals' })
export class TradeJournal {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true })
  ticket!: number;

  @Prop({ required: true, trim: true, maxlength: 32 })
  symbol!: string;

  @Prop({ type: String, required: true, enum: ['BUY', 'SELL'] })
  side!: 'BUY' | 'SELL';

  @Prop({ required: true })
  volume!: number;

  @Prop({ required: true })
  entryPrice!: number;

  @Prop()
  stopLoss?: number;

  @Prop()
  takeProfit1?: number;

  @Prop()
  takeProfit2?: number;

  @Prop()
  exitPrice?: number;

  @Prop({ type: String, enum: ['SL', 'TP1', 'TP2', 'PROFIT_PROTECT', 'PROFIT_PROTECT_FULL', 'OPPOSITE', 'LOSS_GUARD', 'MONEY', 'OTHER', 'OPEN'], default: 'OPEN' })
  exitReason!: TradeExitReason;

  @Prop({ default: false })
  tp1Hit!: boolean;

  @Prop({ default: false })
  tp2Hit!: boolean;

  @Prop({ default: false })
  slHit!: boolean;

  @Prop()
  points?: number;

  @Prop()
  pips?: number;

  @Prop()
  usd?: number;

  /** Best price in the trade's favour while it was open, and what it would have made there. */
  @Prop()
  highPrice?: number;

  @Prop()
  highPoints?: number;

  @Prop()
  highPips?: number;

  @Prop()
  highUsd?: number;

  @Prop({ type: Date, required: true })
  openedAt!: Date;

  @Prop({ type: Date })
  closedAt?: Date;

  @Prop({ trim: true, maxlength: 32 })
  strategyId?: string;
}

export const TradeJournalSchema = SchemaFactory.createForClass(TradeJournal);
TradeJournalSchema.index({ ownerId: 1, ticket: 1 }, { unique: true });
TradeJournalSchema.index({ ownerId: 1, closedAt: -1 });
