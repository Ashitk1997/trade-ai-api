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
  @Prop({ default: '' }) lastError!: string;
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
    strike?: number; optionType?: 'CE' | 'PE'; premiumEntry?: number; premiumStop?: number;
    premiumTarget1?: number; premiumTarget2?: number;
  };
  @Prop({ default: '' }) explanation!: string;
  /** Sent to Telegram (a new BUY decision of a scan). */
  @Prop({ default: false }) alerted!: boolean;
}
export const IndiaFusionSnapshotSchema = SchemaFactory.createForClass(IndiaFusionSnapshot);
IndiaFusionSnapshotSchema.index({ underlying: 1, at: -1 });
IndiaFusionSnapshotSchema.index({ tradingDay: 1, alerted: 1 });
IndiaFusionSnapshotSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 86_400 });
export type IndiaFusionSnapshotDocument = HydratedDocument<IndiaFusionSnapshot>;
