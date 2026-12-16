import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TelegramUserLinkDocument = HydratedDocument<TelegramUserLink>;

export type TelegramLinkStatus = 'disconnected' | 'awaiting_code' | 'awaiting_password' | 'connected' | 'error';

@Schema({ _id: false })
export class LossGuardSettingsRow {
  @Prop({ default: false })
  enabled!: boolean;

  /** No default on purpose: rows saved before the dollar mode have none and stay on pips. */
  @Prop({ type: String, enum: ['pips', 'usd'] })
  bufferMode?: 'pips' | 'usd';

  @Prop({ default: 30, min: 1, max: 100000 })
  bufferPips!: number;

  @Prop({ default: 1, min: 0.01, max: 100000 })
  bufferUsdPer001?: number;

  @Prop({ default: 10, min: 3, max: 600 })
  reEntryDelaySec!: number;

  /** AI re-entry: early re-entry between the SL and X when the Fusion direction agrees. */
  @Prop({ default: false })
  aiReentry?: boolean;

  @Prop({ default: 5, min: 0.1, max: 5000 })
  aiReentrySlPoints?: number;

  @Prop({ default: 5, min: 1, max: 10 })
  aiReentryMinScore?: number;
}

@Schema({ _id: false })
export class ReentrySlSymbolRow {
  @Prop({ required: true, maxlength: 32 })
  symbol!: string;

  @Prop({ required: true, min: 0.00001, max: 100000 })
  points!: number;
}

@Schema({ _id: false })
export class TelegramAccountProfitProtectSettings {
  @Prop({ default: false })
  enabled!: boolean;

  @Prop({ default: 80, min: 50, max: 99 })
  bookPct!: number;

  @Prop({ min: 1, max: 99 })
  bookRetracePct?: number;

  @Prop({ default: 100, min: 1, max: 100 })
  bookVolumePct!: number;

  @Prop({ default: 40, min: 0, max: 99 })
  fullCloseRetracePct!: number;

  @Prop({ default: 10, min: 0, max: 5000 })
  minPeakPoints!: number;

  @Prop({ enum: ['POINTS', 'RISK_PCT'], default: 'POINTS' })
  minPeakMode!: 'POINTS' | 'RISK_PCT';

  @Prop({ default: 50, min: 1, max: 99 })
  minRiskPct!: number;

  @Prop({ default: true })
  reEntryEnabled!: boolean;

  @Prop({ default: true })
  reEntryUseLastBookVolume!: boolean;

  @Prop({ default: 5, min: 0.01, max: 500 })
  reEntrySlPoints!: number;

  /** Re-entry SL per symbol; symbols not listed use reEntrySlPoints. */
  @Prop({ type: [ReentrySlSymbolRow], default: undefined })
  reEntrySlBySymbol?: ReentrySlSymbolRow[];

  @Prop({ default: 0, min: 0, max: 50 })
  maxCycles!: number;

  @Prop({ default: true })
  untilTpOnly!: boolean;

  @Prop({ default: true })
  oppositeFilter!: boolean;

  @Prop({ default: false })
  targetLadderEnabled!: boolean;

  @Prop({ default: 25, min: 1, max: 100 })
  targetLadderTp1Pct!: number;

  @Prop({ default: 25, min: 1, max: 100 })
  targetLadderTp2Pct!: number;

  /** Early exit before the SL + re-entry; independent of `enabled`. */
  @Prop({ type: LossGuardSettingsRow })
  lossGuard?: LossGuardSettingsRow;
}

@Schema({ _id: false })
export class TelegramAccountSmartOrderSettings {
  @Prop({ default: false })
  enabled!: boolean;

  @Prop({ min: 0.01, max: 100 })
  volume?: number;

  @Prop({ min: 0.00001 })
  stopLossPoints?: number;

  @Prop({ min: 0.00001 })
  takeProfitPoints?: number;
}

@Schema({ _id: false })
export class TelegramAutoTradeAccountRow {
  @Prop({ type: Types.ObjectId, required: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, min: 0.01, max: 100, default: 0.01 })
  volume!: number;

  @Prop({ type: TelegramAccountProfitProtectSettings })
  profitProtect?: TelegramAccountProfitProtectSettings;

  @Prop({ type: TelegramAccountSmartOrderSettings })
  smartOrder?: TelegramAccountSmartOrderSettings;
}

@Schema({ _id: false })
export class TelegramSmartOrder {
  @Prop({ type: Types.ObjectId, required: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, min: 0.01, max: 100 })
  volume!: number;

  @Prop({ required: true, min: 0.00001 })
  stopLossPoints!: number;

  @Prop({ required: true, min: 0.00001 })
  takeProfitPoints!: number;
}

@Schema({ collection: 'telegram_user_links', timestamps: true })
export class TelegramUserLink {
  @Prop({ type: Types.ObjectId, required: true, unique: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop()
  phoneNumberMasked?: string;

  @Prop({ required: true })
  sessionCiphertext!: string;

  @Prop({ required: true })
  sessionIv!: string;

  @Prop({ required: true })
  sessionAuthTag!: string;

  @Prop({ enum: ['disconnected', 'awaiting_code', 'awaiting_password', 'connected', 'error'], default: 'disconnected' })
  status!: TelegramLinkStatus;

  @Prop()
  lastError?: string;

  @Prop()
  connectedAt?: Date;

  /** When true, validated live signals may notify via existing Telegram bot alerts. */
  @Prop({ default: false })
  notifyLiveSignals!: boolean;

  /** Copy live messages from enabled monitored groups to another chat as the configured bot. */
  @Prop({ default: false })
  forwardMessagesEnabled!: boolean;

  @Prop({ default: '' })
  forwardMessagesToChatId!: string;

  @Prop({ default: '' })
  forwardMessagesToTitle!: string;

  /** When true, validated live signals place MT5 orders on configured accounts. */
  @Prop({ default: false })
  autoTradeEnabled!: boolean;

  /** Per-account lot size when a live signal arrives. */
  @Prop({ type: [TelegramAutoTradeAccountRow], default: [] })
  autoTradeAccounts!: TelegramAutoTradeAccountRow[];

  @Prop({ default: false })
  smartOrderEnabled!: boolean;

  @Prop({ type: [TelegramSmartOrder], default: [] })
  smartOrders!: TelegramSmartOrder[];

  /** Legacy single-account fields (kept for older clients). */
  @Prop({ type: Types.ObjectId })
  autoTradeAccountId?: Types.ObjectId;

  @Prop({ default: 0.01, min: 0.01, max: 100 })
  autoTradeVolume!: number;

  /** Gold-style points: entry within this distance of bid/ask → market else limit/stop. */
  @Prop({ default: 3, min: 0, max: 500 })
  autoTradeEntryTolerancePoints!: number;

  /**
   * Customer opt-in: apply stop-loss/target edits of an already executed signal to its open positions
   * (risk-reducing SL only; TP only if unchanged since placement). Also needs TELEGRAM_EDIT_APPLY=true.
   */
  @Prop({ default: false })
  applySignalEdits!: boolean;

  /** Trail SL from entry in steps (optional; omit broker TP when enabled). */
  @Prop({ default: false })
  autoTradeTrailSlEnabled!: boolean;

  /** Peak MFE before first SL step (default 20 pts). */
  @Prop({ default: 20, min: 0.01, max: 5000 })
  autoTradeTrailStartPoints!: number;

  /** BUY: each step locks entry + this many points. */
  @Prop({ default: 5, min: 0.01, max: 5000 })
  autoTradeTrailSlUpsidePoints!: number;

  /** SELL: each step locks entry − this many points. */
  @Prop({ default: 5, min: 0.01, max: 5000 })
  autoTradeTrailSlDownsidePoints!: number;

  /** When trailing is on, do not attach a fixed TP from the signal. */
  @Prop({ default: true })
  autoTradeOmitTakeProfit!: boolean;
}

export const TelegramUserLinkSchema = SchemaFactory.createForClass(TelegramUserLink);