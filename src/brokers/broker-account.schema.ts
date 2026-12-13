import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import { TradingMode } from './broker-account-controls';

export type BrokerAccountDocument = HydratedDocument<BrokerAccount>;
export type BrokerPlatform = 'MT4' | 'MT5';
export type { TradingMode };
export type BrokerConnectionStatus =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'DEGRADED'
  | 'UNKNOWN';

@Schema({ _id: false })
class EncryptedCredential {
  @Prop({ required: true })
  ciphertext!: string;

  @Prop({ required: true })
  iv!: string;

  @Prop({ required: true })
  authTag!: string;
}

@Schema({ timestamps: true, collection: 'brokerAccounts' })
export class BrokerAccount {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, enum: ['MT4', 'MT5'] })
  platform!: BrokerPlatform;

  /** User-defined friendly label (e.g. "Main live"). */
  @Prop({ trim: true, maxlength: 80 })
  displayName?: string;

  @Prop({ required: true, trim: true, maxlength: 120 })
  brokerName!: string;

  @Prop({ required: true, trim: true, maxlength: 180 })
  serverName!: string;

  @Prop({ required: true, trim: true, maxlength: 64 })
  accountLogin!: string;

  @Prop({ type: EncryptedCredential, required: true, select: false })
  password!: EncryptedCredential;

  @Prop({ min: 1, max: 65535 })
  port?: number;

  @Prop({ type: String, enum: ['CLUSTER', 'HOST'], default: 'CLUSTER', required: true })
  connectionMode!: 'CLUSTER' | 'HOST';

  @Prop({ type: String, enum: ['DISCONNECTED', 'CONNECTING', 'CONNECTED', 'DEGRADED', 'UNKNOWN'], default: 'DISCONNECTED', required: true })
  connectionStatus!: BrokerConnectionStatus;

  @Prop({ trim: true, maxlength: 80 })
  terminalId?: string;

  @Prop({ type: Date })
  lastCheckedAt?: Date;

  @Prop({ trim: true, maxlength: 240 })
  lastConnectionError?: string;

  /** Stay logged in until the user disconnects or login details change. */
  @Prop({ default: false })
  keepSession!: boolean;

  /** Account can be connected and managed. Does not by itself permit orders. */
  @Prop({ default: true, required: true })
  enabled!: boolean;

  @Prop({ type: String, enum: ['PAPER_TRADING', 'LIVE'], default: 'PAPER_TRADING', required: true })
  tradingMode!: TradingMode;

  /** Stored only. Live order routes are not switched on by this flag. */
  @Prop({ default: false, required: true })
  liveTradingEnabled!: boolean;

  @Prop({ default: false, required: true })
  tradingAllowed!: boolean;

  @Prop({ min: 0 })
  balance?: number;

  @Prop({ min: 0 })
  equity?: number;

  @Prop({ min: 0 })
  margin?: number;

  @Prop({ min: 0 })
  freeMargin?: number;

  @Prop({ trim: true, maxlength: 8, uppercase: true })
  currency?: string;

  /** Canonical → broker symbol names (opt-in; used by Telegram/Fusion execution). */
  @Prop({ type: Object })
  symbolMap?: Record<string, string>;

  /** Suffix for unmapped canonical symbols (e.g. "m", ".r"). */
  @Prop({ trim: true, maxlength: 8 })
  symbolSuffix?: string;

  /** Profit protection for TradeAIPro-Manual / multi-trade positions on this account. */
  @Prop({ type: Object })
  manualProfitProtect?: Record<string, unknown>;

  /**
   * IST-day minimum realized+floating P&L (USD) for this account — all TradeAI sources (TG, Fusion, manual, auto-trade).
   * 0 = off.
   */
  @Prop({ default: 0, min: 0 })
  dailyMinProfitUsd?: number;

  /** Profit lock: share of the day's peak P&L that may be given back before every trade closes (5–90, default 30). */
  @Prop({ default: 30, min: 0, max: 90 })
  dailyProfitLockGivebackPct?: number;

  /**
   * Profit lock, opt-in: after the lock closes everything, re-arm from the booked profit and allow new trades
   * (instead of stopping for the rest of the IST day). Default off.
   */
  @Prop({ default: false })
  dailyProfitLockKeepTrading?: boolean;

  /** Legacy floor-guard band; no longer used by the profit lock. */
  @Prop({ default: 0, min: 0 })
  dailyMinProfitApproachUsd?: number;

  @Prop({ type: Object })
  dailyMinProfitGate?: {
    istDay: string;
    minProfitMet?: boolean;
    peakPnlUsd?: number;
    lockUsd?: number;
    lockHit?: boolean;
    lockHitAt?: string;
    lockCount?: number;
    bankedUsd?: number;
    floorGuardActive?: boolean;
    stopReason?: string;
  };
}

export const BrokerAccountSchema = SchemaFactory.createForClass(BrokerAccount);
BrokerAccountSchema.index(
  { ownerId: 1, platform: 1, serverName: 1, accountLogin: 1 },
  { unique: true },
);
BrokerAccountSchema.index({ terminalId: 1 }, { unique: true, sparse: true });
BrokerAccountSchema.index({ ownerId: 1, enabled: 1, tradingMode: 1 });