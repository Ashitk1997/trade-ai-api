import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ collection: 'ff_calendar_events', timestamps: true })
export class FfCalendarEventDoc {
  @Prop({ required: true, unique: true, index: true }) eventKey: string;
  @Prop({ required: true }) title: string;
  @Prop({ required: true }) country: string;
  @Prop({ required: true }) eventAt: Date;
  @Prop({ required: true }) impact: string;
  @Prop() forecast?: string;
  @Prop() previous?: string;
  @Prop({ type: [String], default: [] }) symbols: string[];
  @Prop() preAlertSentAt?: Date;
}

export type FfCalendarEventDocument = HydratedDocument<FfCalendarEventDoc>;
export const FfCalendarEventSchema = SchemaFactory.createForClass(FfCalendarEventDoc);
FfCalendarEventSchema.index({ eventAt: 1 });