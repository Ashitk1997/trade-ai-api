import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ collection: 'fusion_agent_calls', timestamps: true })
export class TradeJournalEntry {
  @Prop({ required: true, index: true }) ownerId: string;
  @Prop({ required: true, index: true }) importKey: string;
  @Prop({ required: true, index: true }) callAt: Date;
  @Prop({ required: true, index: true }) symbol: string;
  @Prop({ required: true }) side: string;
  @Prop({ required: true }) entry: number;
  @Prop({ required: true }) sl: number;
  @Prop() tp1?: number;
  @Prop() tp2?: number;
  @Prop() tp3?: number;
  @Prop({ default: '5m' }) timeframe: string;
  @Prop() notes?: string;
  @Prop() outcome?: string;
}

export type TradeJournalDocument = HydratedDocument<TradeJournalEntry>;
export const TradeJournalSchema = SchemaFactory.createForClass(TradeJournalEntry);
TradeJournalSchema.index({ ownerId: 1, importKey: 1 }, { unique: true });