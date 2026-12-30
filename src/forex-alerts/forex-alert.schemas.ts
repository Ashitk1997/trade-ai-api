import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/** A user's Telegram groups for forex alerts: the paid default, the free group and the premium link shown there. */
@Schema({ collection: 'forex_alert_channels', timestamps: true })
export class ForexAlertChannel {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ default: '' }) telegramChatId!: string;
  /** Free group: only the entry, once the price is FREE_STEP in profit, then "++" replies up to the target. */
  @Prop({ default: '' }) freeChatId!: string;
  @Prop({ default: '' }) premiumLink!: string;
  /** IST day (YYYY-MM-DD) whose daily report was sent, so it goes once. */
  @Prop({ default: '' }) reportDay!: string;
  @Prop({ default: '' }) reportError!: string;
}
export const ForexAlertChannelSchema = SchemaFactory.createForClass(ForexAlertChannel);
ForexAlertChannelSchema.index({ ownerId: 1 }, { unique: true });

/** One strategy on one symbol and timeframe that sends Telegram alerts (and, for candlestick, may trade on MT5). */
@Schema({ collection: 'forex_alert_settings', timestamps: true })
export class ForexAlertSetting {
  @Prop({ required: true, index: true }) ownerId!: string;
  @Prop({ required: true }) strategyId!: string;
  /** Canonical symbol (XAUUSD, EURUSD…); the MT5 account's own name is looked up when candles are read. */
  @Prop({ required: true }) symbol!: string;
  /** Minutes. */
  @Prop({ required: true }) timeframe!: number;
  @Prop({ default: true }) enabled!: boolean;
  @Prop({ default: true }) sendFree!: boolean;
  /** Empty: the user's default chat. */
  @Prop({ default: '' }) telegramChatId!: string;
  /** Candlestick strategies: an MT5 order on the user's account at the entry. Lots are used only for that order. */
  @Prop({ default: false }) mt5AutoTrade!: boolean;
  @Prop({ default: '' }) accountId!: string;
  @Prop({ default: 0.01 }) lots!: number;
  /** SL trail of that order (strategies/sl-trail.ts): halfway to the target half is closed and the SL moves to the entry. */
  @Prop({ default: false }) slTrail!: boolean;
  /** Open time of the newest closed candle already evaluated (epoch seconds, as MT5 gives it). */
  @Prop({ default: 0 }) lastBarTime!: number;
  @Prop({ default: '' }) lastError!: string;
}
export const ForexAlertSettingSchema = SchemaFactory.createForClass(ForexAlertSetting);
ForexAlertSettingSchema.index({ ownerId: 1, strategyId: 1, symbol: 1, timeframe: 1 }, { unique: true });
export type ForexAlertSettingDocument = HydratedDocument<ForexAlertSetting>;

export type ForexSignalStatus = 'WAITING' | 'OPEN' | 'CLOSED' | 'CANCELLED';
export type ForexExitReason =
  | 'TARGET' | 'STOP_LOSS' | 'WEEK_END' | 'STOPPED'
  | 'INVALIDATED' | 'MISSED' | 'EXPIRED';

/** A signal the forex alert engine follows: waiting for its entry, open, then closed at TP2, SL or the week end. */
@Schema({ collection: 'forex_alert_signals', timestamps: true })
export class ForexAlertSignal {
  @Prop({ required: true, index: true }) ownerId!: string;
  @Prop({ required: true }) settingId!: string;
  @Prop({ required: true }) strategyId!: string;
  @Prop({ required: true }) symbol!: string;
  @Prop({ required: true }) timeframe!: number;
  @Prop({ type: String, required: true, enum: ['BUY', 'SELL'] }) side!: 'BUY' | 'SELL';
  /** The setup's own key, so one setup is announced once. */
  @Prop({ required: true }) key!: string;
  /** IST day the signal was found. */
  @Prop({ required: true }) tradingDay!: string;
  @Prop({ type: String, required: true, enum: ['WAITING', 'OPEN', 'CLOSED', 'CANCELLED'] }) status!: ForexSignalStatus;
  /** MARKET: entered when found. STOP / LIMIT: waits for the price (breakout / retest). */
  @Prop({ type: String, required: true, enum: ['MARKET', 'STOP', 'LIMIT'] }) entryType!: 'MARKET' | 'STOP' | 'LIMIT';
  @Prop({ required: true }) entry!: number;
  @Prop({ required: true }) stop!: number;
  @Prop({ required: true }) target1!: number;
  /** TP1 is the strategy's own level; otherwise 1:1. Either way only a message: the stop never moves. */
  @Prop({ default: false }) target1Own!: boolean;
  @Prop({ required: true }) target!: number;
  /** TP3 of the card for strategies that name one; the trade still ends at `target`. */
  @Prop() target3?: number;
  @Prop({ default: false }) target1Done!: boolean;
  @Prop() pipSize?: number;
  /** Waiting setups end after this time (epoch seconds). */
  @Prop() expiresAt?: number;
  @Prop() entryAt?: Date;
  @Prop() exitAt?: Date;
  @Prop() exitPrice?: number;
  /** Best price in the trade's favour since the entry (highest bid for a BUY, lowest ask for a SELL), for HIGH. */
  @Prop() priceHigh?: number;
  @Prop({ type: String }) exitReason?: ForexExitReason;
  /** Pips for or against at the exit. */
  @Prop() pips?: number;
  @Prop() paidChatId?: string;
  @Prop() paidMessageId?: number;
  @Prop() freeChatId?: string;
  @Prop() freeMessageId?: number;
  @Prop({ default: 0 }) freeStep!: number;
  @Prop({ default: false }) freeDone!: boolean;
  @Prop() mt5Ticket?: number;
  /** SL trail of the MT5 order: account, lots and step as they were at the entry; set while it is followed. */
  @Prop() mt5AccountId?: string;
  @Prop() mt5Lots?: number;
  @Prop() mt5StepTarget?: number;
  @Prop() mt5StepTries?: number;
  @Prop() mt5HalfDone?: boolean;
  @Prop() mt5StepDone?: boolean;
  @Prop() mt5Error?: string;
}
export const ForexAlertSignalSchema = SchemaFactory.createForClass(ForexAlertSignal);
ForexAlertSignalSchema.index({ settingId: 1, key: 1 }, { unique: true });
ForexAlertSignalSchema.index({ status: 1 });
export type ForexAlertSignalDocument = HydratedDocument<ForexAlertSignal>;
