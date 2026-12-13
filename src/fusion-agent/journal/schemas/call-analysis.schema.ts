import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ collection: 'fusion_agent_call_analyses', timestamps: true })
export class CallAnalysis {
  @Prop({ type: Types.ObjectId, ref: 'TradeJournalEntry', required: true, unique: true, index: true })
  journalId: Types.ObjectId;
  @Prop({ type: [String], default: [] }) strategyTags: string[];
  @Prop() reasonMr?: string;
  @Prop() reasonEn?: string;
  @Prop() reasonHi?: string;
  @Prop({ type: Object }) featuresSummary?: Record<string, unknown>;
}

export type CallAnalysisDocument = HydratedDocument<CallAnalysis>;
export const CallAnalysisSchema = SchemaFactory.createForClass(CallAnalysis);