import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ collection: 'fusion_agent_candles', timestamps: true })
export class CandleRecord {
  @Prop({ required: true, index: true }) symbol: string;
  @Prop({ required: true, index: true }) timeframe: string;
  @Prop({ required: true, index: true }) time: Date;
  @Prop({ required: true }) open: number;
  @Prop({ required: true }) high: number;
  @Prop({ required: true }) low: number;
  @Prop({ required: true }) close: number;
  @Prop({ default: 0 }) volume: number;
  @Prop({ required: true }) provider: string;
  @Prop({ default: true }) isClosed: boolean;
}
export type CandleDocument = HydratedDocument<CandleRecord>;
export const CandleSchema = SchemaFactory.createForClass(CandleRecord);
CandleSchema.index({ provider: 1, symbol: 1, timeframe: 1, time: 1 }, { unique: true });
