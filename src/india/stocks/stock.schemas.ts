import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import type { PartMark, StockView, StockYear } from './stock-rules';
import type { StockInfo } from './nifty500';

/** [time, open, high, low, close] */
export type Row = [number, number, number, number, number];

/** Candles of one stock, so a restart does not read them all again. Written by the worker only. */
@Schema({ collection: 'stock_candles' })
export class StockCandles {
  @Prop({ required: true }) symbol!: string;
  /** IST day on which the finished days were read; '' = never. */
  @Prop({ default: '' }) day!: string;
  @Prop({ type: [Array], default: [] }) m15!: Row[];
  @Prop({ type: [Array], default: [] }) m30!: Row[];
  @Prop({ type: [Array], default: [] }) d1!: Row[];
  /** Week and month candles, read once in a few weeks: the newer ones are made from `d1`. */
  @Prop({ type: [Array], default: [] }) w1!: Row[];
  @Prop({ type: [Array], default: [] }) mo1!: Row[];
  /** IST day on which they were read; '' = never. */
  @Prop({ default: '' }) longDay!: string;
  /** 15-minute candles of `todayDay`, built from one-minute prices, complete up to `todayTo` (epoch seconds). */
  @Prop({ type: [Array], default: [] }) today!: Row[];
  @Prop({ default: 0 }) todayTo!: number;
}
export const StockCandlesSchema = SchemaFactory.createForClass(StockCandles);
StockCandlesSchema.index({ symbol: 1 }, { unique: true });

/** What the page shows: one document per timeframe with all stocks. */
@Schema({ collection: 'stock_boards' })
export class StockBoard {
  @Prop({ required: true }) timeframe!: number;
  /** Start of the newest candle in it. */
  @Prop({ default: 0 }) barTime!: number;
  @Prop({ default: 0 }) updatedAt!: number;
  @Prop({ type: [Object], default: [] }) rows!: StockView[];
  /** Only on YEAR_TF, instead of `rows`. */
  @Prop({ type: [Object], default: undefined }) years?: StockYear[];
}
export const StockBoardSchema = SchemaFactory.createForClass(StockBoard);
StockBoardSchema.index({ timeframe: 1 }, { unique: true });

/** One document (`key: 'state'`): the stock list, the last prices, and how far loading is. */
@Schema({ collection: 'stock_state' })
export class StockState {
  @Prop({ required: true }) key!: string;
  @Prop({ type: [Array], default: [] }) list!: StockInfo[];
  /** Epoch seconds of the last try to read NSE's list. */
  @Prop({ default: 0 }) listAt!: number;
  /** [symbol, last price, previous close] */
  @Prop({ type: [Array], default: [] }) prices!: Array<[string, number, number]>;
  @Prop({ default: 0 }) pricesAt!: number;
  @Prop({ default: 0 }) loaded!: number;
  @Prop({ default: 0 }) total!: number;
  @Prop({ default: '' }) error!: string;
}
export const StockStateSchema = SchemaFactory.createForClass(StockState);
StockStateSchema.index({ key: 1 }, { unique: true });

/** A signal on one stock and timeframe, the same for every user. Alerts only. */
@Schema({ collection: 'stock_signals', timestamps: true })
export class StockSignal {
  @Prop({ required: true }) symbol!: string;
  @Prop({ required: true }) timeframe!: number;
  @Prop({ type: String, required: true, enum: ['BUY', 'SELL'] }) side!: 'BUY' | 'SELL';
  @Prop({ required: true }) barTime!: number;
  @Prop({ required: true }) entry!: number;
  @Prop({ required: true }) stopLoss!: number;
  @Prop({ type: [Object], default: [] }) parts!: PartMark[];
  @Prop({ required: true }) readTo!: number;
  @Prop({ type: String }) exitReason?: 'CLOUD' | 'STOP_LOSS';
  @Prop() exitPrice?: number;
  @Prop() exitTime?: number;
  /** Result in percent, all three parts. */
  @Prop() percent?: number;
  @Prop({ default: true }) open!: boolean;
  /** Found in the history when the stock was first read: never announced. */
  @Prop({ default: false }) seeded!: boolean;
}
export const StockSignalSchema = SchemaFactory.createForClass(StockSignal);
StockSignalSchema.index({ symbol: 1, timeframe: 1, barTime: 1 }, { unique: true });
StockSignalSchema.index({ timeframe: 1, open: 1 });
StockSignalSchema.index({ timeframe: 1, barTime: -1 });
export type StockSignalDocument = HydratedDocument<StockSignal>;

/** One user's Telegram alerts of one timeframe. */
@Schema({ collection: 'stock_alerts', timestamps: true })
export class StockAlert {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) timeframe!: number;
  /** SELL signals are information only: a stock cannot be sold short overnight. */
  @Prop({ default: false }) withSell!: boolean;
  /** Only the user's starred stocks. */
  @Prop({ default: false }) starredOnly!: boolean;
  @Prop({ default: true }) enabled!: boolean;
  /** Empty: the user's default India alert chat. */
  @Prop({ default: '' }) telegramChatId!: string;
  /** Candle start of the newest signal that was there already: exits are sent only for later ones, whose entry was sent too. */
  @Prop({ required: true }) since!: number;
  /** Start of the newest candle announced, so it goes once. */
  @Prop({ default: 0 }) lastBarTime!: number;
  @Prop({ default: '' }) lastError!: string;
}
export const StockAlertSchema = SchemaFactory.createForClass(StockAlert);
StockAlertSchema.index({ ownerId: 1, timeframe: 1 }, { unique: true });
export type StockAlertDocument = HydratedDocument<StockAlert>;

@Schema({ collection: 'stock_stars' })
export class StockStars {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ type: [String], default: [] }) symbols!: string[];
}
export const StockStarsSchema = SchemaFactory.createForClass(StockStars);
StockStarsSchema.index({ ownerId: 1 }, { unique: true });

export const STOCK_MODELS = [
  { name: StockCandles.name, schema: StockCandlesSchema }, { name: StockBoard.name, schema: StockBoardSchema },
  { name: StockState.name, schema: StockStateSchema }, { name: StockSignal.name, schema: StockSignalSchema },
  { name: StockAlert.name, schema: StockAlertSchema }, { name: StockStars.name, schema: StockStarsSchema },
];
