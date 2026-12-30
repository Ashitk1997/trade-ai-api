import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ collection: 'daily_report_runs', timestamps: true })
export class DailyReportRun {
  /** Report day and Telegram group ("2026-12-30 -100123"): one report a day for each group. */
  @Prop({ required: true, unique: true, index: true }) istDate: string;
  @Prop({ required: true }) alertCount: number;
  @Prop() telegramMessageId?: number;
}

export type DailyReportRunDocument = HydratedDocument<DailyReportRun>;
export const DailyReportRunSchema = SchemaFactory.createForClass(DailyReportRun);