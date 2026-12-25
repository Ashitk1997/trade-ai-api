import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { ExitReason } from '../engine/schemas';
import { ENTRY_TYPES, EntryType } from '../strategy/strategy.types';

/** Where a user's alerts go when a strategy row has no chat of its own. */
@Schema({ collection: 'alert_channels', timestamps: true })
export class AlertChannel {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ default: '' }) telegramChatId!: string;
  /** IST day (YYYY-MM-DD) whose daily report was sent, so it goes once. */
  @Prop({ default: '' }) reportDay!: string;
  @Prop({ default: '' }) reportError!: string;
  /** Free group: only the entry, once the premium is FREE_STEP above it, then "₹125 ++" replies up to the target. */
  @Prop({ default: '' }) freeChatId!: string;
  /** Premium group join link, shown in free group messages. */
  @Prop({ default: '' }) premiumLink!: string;
}
export const AlertChannelSchema = SchemaFactory.createForClass(AlertChannel);
AlertChannelSchema.index({ ownerId: 1 }, { unique: true });

/** One strategy on one index and timeframe that sends Telegram alerts. It never trades. */
@Schema({ collection: 'alert_settings', timestamps: true })
export class AlertSetting {
  @Prop({ required: true, index: true }) ownerId!: string;
  @Prop({ required: true }) strategyId!: string;
  @Prop({ required: true }) underlying!: string;
  @Prop({ required: true }) timeframe!: number;
  @Prop({ required: true }) slBufferPoints!: number;
  /** Shown in the entry message (lots and quantity); alerts never trade. */
  @Prop({ default: 1 }) lots!: number;
  @Prop({ default: true }) enabled!: boolean;
  /** Its entries also go to the free group (when one is set). */
  @Prop({ default: true }) sendFree!: boolean;
  /** Empty: the user's default chat. */
  @Prop({ default: '' }) telegramChatId!: string;
  /** Start of the newest candle already checked, so a candle is never evaluated twice. */
  @Prop({ default: 0 }) lastBarTime!: number;
  @Prop({ default: '' }) lastError!: string;
}
export const AlertSettingSchema = SchemaFactory.createForClass(AlertSetting);
AlertSettingSchema.index({ ownerId: 1, strategyId: 1, underlying: 1, timeframe: 1 }, { unique: true });
export type AlertSettingDocument = HydratedDocument<AlertSetting>;

export type AlertStatus = 'WAITING' | 'OPEN' | 'CLOSED' | 'CANCELLED';

/**
 * A setup the alert engine found and follows with the same rules as a paper trade (engine/rules.ts), only without
 * buying anything. The fields the rules read have the same names as on a Trade.
 */
@Schema({ collection: 'alert_signals', timestamps: true })
export class AlertSignal {
  @Prop({ required: true, index: true }) ownerId!: string;
  @Prop({ required: true }) settingId!: string;
  @Prop({ required: true }) strategyId!: string;
  @Prop({ required: true }) underlying!: string;
  @Prop({ required: true }) timeframe!: number;
  @Prop({ type: String, required: true, enum: ['BUY', 'SELL'] }) side!: 'BUY' | 'SELL';
  @Prop({ required: true }) tradingDay!: string;
  /** Start of the candle that completed the setup. */
  @Prop({ required: true }) barTime!: number;
  @Prop({ type: String, required: true, enum: ['WAITING', 'OPEN', 'CLOSED', 'CANCELLED'] }) status!: AlertStatus;
  @Prop({ type: String, default: 'STOP', enum: ENTRY_TYPES }) entryType!: EntryType;
  @Prop({ required: true }) spotEntry!: number;
  @Prop({ required: true }) spotStop!: number;
  @Prop() spotTarget1?: number;
  /** Missing when the strategy has its own exits. */
  @Prop() spotTarget?: number;
  @Prop({ default: false }) target1Done!: boolean;
  /** The setting's lots when the setup was found, and the option's lot size at the entry. */
  @Prop() lots?: number;
  @Prop() lotSize?: number;
  /**
   * TP1 of the message for strategies without their own: 1:1 (see messageTarget1). Only a message:
   * nothing is booked and the stop loss stays, so alerts keep the same result as paper trades and backtests.
   */
  @Prop() alertTarget1?: number;
  @Prop({ default: false }) alertTarget1Done!: boolean;
  /** Never set: an alert has no manual close. Read by the shared rules. */
  @Prop({ default: false }) exitRequested!: boolean;
  /**
   * Signal card, before the entry: the option nearest the entry level and its estimated prices there and at the stop
   * loss and targets (setupPremiumPlan). Empty without an option price; the card then shows index levels.
   */
  @Prop() setupStrike?: number;
  @Prop() setupPremiumEntry?: number;
  @Prop() setupPremiumStop?: number;
  @Prop() setupPremiumTarget1?: number;
  @Prop() setupPremiumTarget?: number;
  /** The at-the-money option when the index reached the entry. */
  @Prop() strike?: number;
  @Prop() optionType?: string;
  @Prop() expiry?: string;
  /** Upstox key of that option, to read its price at the exit. */
  @Prop() optionKey?: string;
  /** Option prices: the real price at the entry, and the price at the index's stop loss and targets (alert-premium.ts). */
  @Prop() premiumEntry?: number;
  @Prop() premiumStop?: number;
  @Prop() premiumTarget1?: number;
  @Prop() premiumTarget?: number;
  /** The option's real price when the signal closed. */
  @Prop() premiumAtExit?: number;
  /**
   * Highest option price seen from the entry to the exit (read every few seconds, so a spike between two reads can be
   * missed). For the daily report: how far the trade went in favour before its exit.
   */
  @Prop() premiumHigh?: number;
  @Prop() entryAt?: Date;
  @Prop() spotAtEntry?: number;
  @Prop() target1At?: Date;
  /** Strategies with their own exits: as on a Trade, and the index and option price when each part was announced. */
  @Prop() partsReadTo?: number;
  @Prop({ type: [String], default: undefined }) partsDue?: string[];
  @Prop({ type: [String], default: undefined }) partsBroken?: string[];
  @Prop() partExit?: string;
  @Prop({ type: [Object], default: undefined }) partMarks?: Array<{ part: string; spot: number; premium?: number }>;
  @Prop() exitAt?: Date;
  @Prop() spotAtExit?: number;
  @Prop({ type: String }) exitReason?: ExitReason;
  /** Index points for or against, both halves averaged when TP1 was reached. */
  @Prop() points?: number;
  /** The first (signal) message in the paid group; later messages reply to it. */
  @Prop() paidChatId?: string;
  @Prop() paidMessageId?: number;
  /** Free group of this signal, chosen at the entry; empty when its entries do not go there. */
  @Prop() freeChatId?: string;
  @Prop() freeMessageId?: number;
  /** How many FREE_STEP rises above the entry premium were sent to the free group, and whether the target was. */
  @Prop({ default: 0 }) freeStep!: number;
  @Prop({ default: false }) freeDone!: boolean;
}
export const AlertSignalSchema = SchemaFactory.createForClass(AlertSignal);
AlertSignalSchema.index({ settingId: 1, barTime: 1 }, { unique: true });
AlertSignalSchema.index({ status: 1 });
export type AlertSignalDocument = HydratedDocument<AlertSignal>;
