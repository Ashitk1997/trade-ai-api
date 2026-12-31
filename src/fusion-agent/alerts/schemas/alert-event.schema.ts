import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { TelegramSignalTradeExecution } from '../../../telegram-group-signals/schemas/telegram-ingested-signal.schema';

/** Highest target reached before the SL, with the profit of closing there: 0.01 lot, usual spread taken off. */
export type AlertResult = {
  status: 'LIVE' | 'TP1' | 'TP2' | 'TP3' | 'SL' | 'NO_DATA';
  /** Still running: a higher target can follow. */
  open: boolean;
  points?: number;
  usd?: number;
  endedAt?: Date;
};

@Schema({ collection: 'fusion_agent_alerts', timestamps: true })
export class AlertEvent {
  @Prop({ required: true, index: true }) ownerId: string;
  @Prop({ index: true }) symbol: string;
  @Prop({ index: true }) timeframe: string;
  @Prop({ required: true }) decision: string;
  @Prop({ required: true, index: true }) dedupeKey: string;
  /** Score left this side (WAIT or opposite). Back after a full candle = a new alert; sooner = same signal. */
  @Prop() signalEndedAt?: Date;
  /** Replaced by a newer alert of the same symbol + timeframe + side; kept as history under its own dedupeKey. */
  @Prop() archivedAt?: Date;
  @Prop({ required: true }) finalScore: number;
  @Prop() technicalScore: number;
  @Prop() newsScore: number;
  @Prop() socialScore: number;
  @Prop() entry?: number;
  @Prop() sl?: number;
  @Prop() tp1?: number;
  @Prop() tp2?: number;
  @Prop() tp3?: number;
  /** The rule this alert started with: at TP1 the SL moves to the entry. Switching the setting later does not change it. */
  @Prop() slTrail?: boolean;
  @Prop() pulseSummary: string;
  @Prop() marketPulse?: string;
  @Prop() geminiExplain?: string;
  @Prop() learnedStrategy?: string;
  @Prop() learnedStrategyCount?: number;
  @Prop() learnedStrategyNote?: string;
  @Prop() signalStrategy?: string;
  @Prop() signalStrategySource?: string;
  /** Frozen scalp levels — outcome uses these, not live ATR updates on same dedupeKey */
  @Prop() signalAt?: Date;
  @Prop() signalEntry?: number;
  @Prop() signalSl?: number;
  @Prop() signalTp1?: number;
  @Prop() signalTp2?: number;
  @Prop() signalTp3?: number;
  @Prop({ type: [Object], default: [] }) newsItems: { title: string; url?: string; sentiment: number }[];
  @Prop() socialDetail?: string;
  @Prop() telegramSentAt?: Date;
  @Prop() telegramMessageId?: number;
  /** The Telegram group the alert is in. */
  @Prop() telegramChatId?: string;
  /** The group already had this alert from another account: message id and time are that one's, and nothing more is sent for this row. */
  @Prop() telegramRepeat?: boolean;
  @Prop() exitPrice?: number;
  @Prop() telegramTp1At?: Date;
  @Prop() telegramTp2At?: Date;
  @Prop() telegramTp3At?: Date;
  @Prop() telegramSlAt?: Date;
  @Prop({ type: [TelegramSignalTradeExecution], default: [] })
  mt5TradeExecutions?: TelegramSignalTradeExecution[];

  @Prop()
  mt5AutoTradeError?: string;

  @Prop()
  mt5AutoTradeAt?: Date;

  @Prop({ type: Object })
  tradeOutcome?: {
    tp1Hit?: boolean;
    tp2Hit?: boolean;
    tp3Hit?: boolean;
    slHit?: boolean;
    firstEvent?: string;
    bestHitPts?: number;
    maxHighPts?: number;
    returnFromHighPts?: number;
    slLossPts?: number;
    slWickOnly?: boolean;
    summaryMr?: string;
    summaryEn?: string;
    computedAt?: Date;
  };
  @Prop({ type: Object })
  result?: AlertResult;

  createdAt?: Date;
  updatedAt?: Date;
}

export type AlertEventDocument = HydratedDocument<AlertEvent>;
export const AlertEventSchema = SchemaFactory.createForClass(AlertEvent);
AlertEventSchema.index({ ownerId: 1, dedupeKey: 1 }, { unique: true });
AlertEventSchema.index({ ownerId: 1, createdAt: -1 });