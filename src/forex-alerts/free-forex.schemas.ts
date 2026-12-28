import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** One minute of free gold prices (bid). A row without prices: the market was closed and the price was watched. */
@Schema({ collection: 'forex_free_minutes' })
export class ForexFreeMinute {
  @Prop({ required: true }) symbol!: string;
  /** Minute start, real UTC seconds. */
  @Prop({ required: true }) time!: number;
  @Prop() open?: number;
  @Prop() high?: number;
  @Prop() low?: number;
  @Prop() close?: number;
  /** For the clean-up of old rows. */
  @Prop({ required: true }) at!: Date;
}
export const ForexFreeMinuteSchema = SchemaFactory.createForClass(ForexFreeMinute);
ForexFreeMinuteSchema.index({ symbol: 1, time: 1 }, { unique: true });
ForexFreeMinuteSchema.index({ at: 1 }, { expireAfterSeconds: 60 * 86_400 });

/** The last closed candles read from MT5, so gold alerts have their history when MT5 is lost. */
@Schema({ collection: 'forex_bar_snapshots' })
export class ForexBarSnapshot {
  @Prop({ required: true }) symbol!: string;
  @Prop({ required: true }) periodSec!: number;
  /** [server time, open, high, low, close], oldest first. */
  @Prop({ type: [[Number]], default: [] }) bars!: number[][];
}
export const ForexBarSnapshotSchema = SchemaFactory.createForClass(ForexBarSnapshot);
ForexBarSnapshotSchema.index({ symbol: 1, periodSec: 1 }, { unique: true });

/** What was learned from the owner's MT5: its server clock. */
@Schema({ collection: 'forex_feed_state' })
export class ForexFeedState {
  @Prop({ required: true, unique: true }) key!: string;
  @Prop({ required: true }) offsetSec!: number;
  /** When it was seen, UTC seconds. */
  @Prop({ required: true }) at!: number;
}
export const ForexFeedStateSchema = SchemaFactory.createForClass(ForexFeedState);
