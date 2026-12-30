import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';
import type { FusionDecision } from './fusion-scores';

/**
 * Indices alerted unless the owner picks others. BANKNIFTY is left out: it lost in the 6-month backtest (Jun-Dec 2026).
 * It is still scored on the dashboard and can be switched on.
 */
export const DEFAULT_FUSION_INDICES = ['NIFTY', 'SENSEX'];

/**
 * Last time (IST, not included) a new alert may be sent; the owner picks one. In the 6-month backtest (Jun-Dec 2026)
 * NIFTY + SENSEX made +0.23 R a trade on alerts before 13:00 and lost a little on later ones.
 */
export const ALERT_UNTIL_OPTIONS = ['13:00', '15:15', '15:30'] as const;
export type AlertUntil = (typeof ALERT_UNTIL_OPTIONS)[number];
export const DEFAULT_ALERT_UNTIL: AlertUntil = '15:15';

/** One owner's India Fusion alerts: on or off, which indices, and where they go. */
@Schema({ collection: 'india_fusion_settings', timestamps: true })
export class IndiaFusionSetting {
  @Prop({ required: true }) ownerId!: string;
  @Prop({ default: false }) enabled!: boolean;
  @Prop({ type: [String], default: DEFAULT_FUSION_INDICES }) underlyings!: string[];
  /** Empty: the owner's India alerts chat. */
  @Prop({ default: '' }) telegramChatId!: string;
  /** Adds an AI explanation to alerts when an LLM key is set (it costs API usage). */
  @Prop({ default: true }) aiExplain!: boolean;
  @Prop({ type: String, default: DEFAULT_ALERT_UNTIL, enum: ALERT_UNTIL_OPTIONS }) alertUntil!: AlertUntil;
  /** SL trail: at TP1 the stop loss of the paper trade moves to the entry; missing = off. */
  @Prop() slTrail?: boolean;
  @Prop({ default: '' }) lastError!: string;
  /** IST day whose paper-trade report was sent, so it goes once. */
  @Prop({ default: '' }) reportDay!: string;
  /** Platform staff when the owner last opened or saved it: staff need no plan. Others need India Fusion AI in their plan or add-on. */
  @Prop({ default: false }) staff!: boolean;
}
export const IndiaFusionSettingSchema = SchemaFactory.createForClass(IndiaFusionSetting);
IndiaFusionSettingSchema.index({ ownerId: 1 }, { unique: true });

/** One scan of one index: the scores, the decision and the plan. Kept 30 days. */
@Schema({ collection: 'india_fusion_snapshots', timestamps: true })
export class IndiaFusionSnapshot {
  @Prop({ required: true }) underlying!: string;
  @Prop({ required: true }) tradingDay!: string;
  /** Epoch seconds of the scan. */
  @Prop({ required: true }) at!: number;
  /** SCAN: the worker's 5-minute scan; MANUAL: a refresh from the dashboard (never alerted). */
  @Prop({ type: String, default: 'SCAN', enum: ['SCAN', 'MANUAL'] }) source!: 'SCAN' | 'MANUAL';
  @Prop({ type: String, required: true, enum: ['BUY_CE', 'BUY_PE', 'WAIT'] }) decision!: FusionDecision;
  @Prop({ required: true }) score!: number;
  @Prop({ required: true }) confidence!: number;
  @Prop({ required: true }) spot!: number;
  @Prop({ required: true }) technical!: number;
  @Prop() options?: number;
  @Prop() news?: number;
  @Prop() pcr?: number;
  @Prop() support?: number;
  @Prop() resistance?: number;
  @Prop({ default: false }) expiryDay!: boolean;
  @Prop() expiry?: string;
  @Prop({ type: MongooseSchema.Types.Mixed }) reasons?: { technical: string[]; options: string[]; news: string[]; notes: string[] };
  @Prop({ type: MongooseSchema.Types.Mixed }) headlines?: Array<{ title: string; source: string; url?: string; tone: number }>;
  @Prop({ type: MongooseSchema.Types.Mixed }) plan?: {
    entry: number; stop: number; target1: number; target2: number; risk: number;
    strike?: number; optionType?: 'CE' | 'PE'; optionKey?: string; premiumEntry?: number; premiumStop?: number;
    premiumTarget1?: number; premiumTarget2?: number;
  };
  @Prop({ default: '' }) explanation!: string;
  /** Sent to Telegram (a new BUY decision of a scan). */
  @Prop({ default: false }) alerted!: boolean;
  /** Alerted only to owners with the SL trail on; the others had their trade still open. */
  @Prop() trailOnly?: boolean;
}
export const IndiaFusionSnapshotSchema = SchemaFactory.createForClass(IndiaFusionSnapshot);
IndiaFusionSnapshotSchema.index({ underlying: 1, at: -1 });
IndiaFusionSnapshotSchema.index({ tradingDay: 1, alerted: 1 });
IndiaFusionSnapshotSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 86_400 });
export type IndiaFusionSnapshotDocument = HydratedDocument<IndiaFusionSnapshot>;

/** Where an alert was sent, for the replies to it. `ownerId` is missing on messages of before 30 December 2026. */
export type FusionMessage = { ownerId?: string; chatId: string; messageId: number };

/** BREAKEVEN: only with the SL trail, sold at the entry after TP1. */
export type FusionExitReason = 'TARGET' | 'STOP_LOSS' | 'BREAKEVEN' | 'SQUARE_OFF' | 'REVERSED';

/**
 * Phase 2: the paper trade of one Fusion alert, on the ATM option at its real price (Upstox). One open trade per index;
 * owners with the SL trail on have a trade of their own, because it ends at another time.
 * Exits at TP2, the stop loss or 15:15, whichever comes first, from index levels like the backtest. TP1 is a message only;
 * with the SL trail it also moves the stop loss to the entry (1 lot cannot be halved, so nothing is sold).
 * Never orders anything.
 */
@Schema({ collection: 'india_fusion_trades', timestamps: true })
export class IndiaFusionTrade {
  @Prop({ required: true }) snapshotId!: string;
  @Prop({ required: true, index: true }) underlying!: string;
  @Prop({ required: true, index: true }) tradingDay!: string;
  @Prop({ type: String, required: true, enum: ['CE', 'PE'] }) optionType!: 'CE' | 'PE';
  @Prop({ required: true }) strike!: number;
  @Prop({ required: true }) expiry!: string;
  @Prop({ required: true }) optionKey!: string;
  /** P&L is for one lot of this size. Never shown in Telegram. */
  @Prop({ required: true }) lotSize!: number;
  @Prop({ type: String, required: true, enum: ['OPEN', 'CLOSED'] }) status!: 'OPEN' | 'CLOSED';
  /** Epoch seconds. */
  @Prop({ required: true }) entryAt!: number;
  @Prop({ required: true }) spotEntry!: number;
  @Prop({ required: true }) spotStop!: number;
  @Prop({ required: true }) spotTarget1!: number;
  @Prop({ required: true }) spotTarget2!: number;
  @Prop({ required: true }) premiumEntry!: number;
  @Prop() premiumHigh?: number;
  @Prop() lastPrice?: number;
  @Prop() lastSpot?: number;
  @Prop({ default: false }) target1Done!: boolean;
  /** The rule this trade started with; switching the setting later does not change it. */
  @Prop() slTrail?: boolean;
  /** Owners the alert was for; missing on trades of before 31 December 2026. */
  @Prop({ type: [String], default: undefined }) owners?: string[];
  @Prop() exitAt?: number;
  @Prop() spotExit?: number;
  @Prop() premiumExit?: number;
  @Prop({ type: String, enum: ['TARGET', 'STOP_LOSS', 'BREAKEVEN', 'SQUARE_OFF', 'REVERSED'] }) exitReason?: FusionExitReason;
  /** Option points (exit - entry), rupees for one lot before and after estimated charges. */
  @Prop() points?: number;
  @Prop() pnl?: number;
  @Prop() charges?: number;
  @Prop() netPnl?: number;
  /** The alert message in each chat, so the updates are replies to it. */
  @Prop({ type: [{ ownerId: String, chatId: String, messageId: Number, _id: false }], default: [] }) messages!: FusionMessage[];
}
export const IndiaFusionTradeSchema = SchemaFactory.createForClass(IndiaFusionTrade);
IndiaFusionTradeSchema.index({ status: 1, underlying: 1 });
IndiaFusionTradeSchema.index({ entryAt: -1 });

export type FusionBacktestStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED';

/**
 * A backtest of the agent's alerts and paper trades on past index candles (technical part only). Runs in the India
 * backtest process; the results are stored here.
 */
@Schema({ collection: 'india_fusion_backtests', timestamps: true })
export class IndiaFusionBacktest {
  @Prop({ required: true }) ownerId!: string;
  /** YYYY-MM-DD, both included. */
  @Prop({ required: true }) from!: string;
  @Prop({ required: true }) to!: string;
  @Prop({ type: [String], required: true }) underlyings!: string[];
  @Prop({ type: String, default: DEFAULT_ALERT_UNTIL, enum: ALERT_UNTIL_OPTIONS }) alertUntil!: AlertUntil;
  /** SL trail: the stop loss moves to the entry at TP1; missing = off. */
  @Prop() slTrail?: boolean;
  @Prop({ type: String, default: 'QUEUED', enum: ['QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED'] }) status!: FusionBacktestStatus;
  /** True while queued or running. */
  @Prop({ default: true }) active!: boolean;
  /** 0 to 100. */
  @Prop({ default: 0 }) progress!: number;
  @Prop({ default: '' }) error!: string;
  @Prop({ default: 0 }) attempts!: number;
  /** Set while running; an old value means the process died. */
  @Prop() heartbeatAt?: Date;
  /** Today's lot size of each index, used for every trade. */
  @Prop({ type: MongooseSchema.Types.Mixed }) lotSizes?: Record<string, number>;
  @Prop({ type: MongooseSchema.Types.Mixed }) summary?: unknown;
  @Prop({ type: MongooseSchema.Types.Mixed }) byIndex?: unknown;
  @Prop({ type: MongooseSchema.Types.Mixed }) byHour?: unknown;
  @Prop({ type: MongooseSchema.Types.Mixed }) months?: unknown;
  @Prop({ type: MongooseSchema.Types.Mixed }) trades?: unknown[];
}
export const IndiaFusionBacktestSchema = SchemaFactory.createForClass(IndiaFusionBacktest);
IndiaFusionBacktestSchema.index({ ownerId: 1, createdAt: -1 });
IndiaFusionBacktestSchema.index({ status: 1, createdAt: 1 });
IndiaFusionBacktestSchema.index({ ownerId: 1 }, { unique: true, name: 'one_active_per_owner', partialFilterExpression: { active: true } });
export type IndiaFusionBacktestDocument = HydratedDocument<IndiaFusionBacktest>;
