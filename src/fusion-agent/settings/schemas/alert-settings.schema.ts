import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { TelegramAutoTradeAccountRow } from '../../../telegram-group-signals/schemas/telegram-user-link.schema';

@Schema({ _id: false })
export class FusionMt5DailyGateRow {
  @Prop({ required: true }) accountId!: string;
  @Prop({ required: true, maxlength: 10 }) istDay!: string;
  @Prop({ default: false }) minProfitMet?: boolean;
  @Prop({ default: false }) floorGuardActive?: boolean;
  /** @deprecated legacy */ @Prop({ default: false }) stopped?: boolean;
  @Prop() stopReason?: string;
}

@Schema({ collection: 'fusion_agent_alert_settings', timestamps: true })
export class AlertSettingsDoc {
  @Prop({ required: true, unique: true, index: true }) ownerId: string;
  @Prop({ default: true }) pushEnabled: boolean;
  @Prop({ type: [String], default: ['5m', '15m', '1h', '4h'] }) defaultAlertTimeframes: string[];
  @Prop({ type: Object, default: {} }) perSymbol: Record<string, string[]>;
  @Prop({ default: true }) telegramEnabled: boolean;
  /** Fusion BUY/SELL + bias + TP/SL replies (else TELEGRAM_CHAT_ID). */
  @Prop({ type: String }) telegramChatId?: string;
  /** Breaking news + calendar pre-alerts (else fusion group, then TELEGRAM_CHAT_ID). */
  @Prop({ type: String }) newsTelegramChatId?: string;
  @Prop({ default: true }) newsAlertsEnabled: boolean;
  @Prop({ default: true }) calendarAlertsEnabled: boolean;
  /** Direction / range INTEL guide → news Telegram group. */
  @Prop({ default: true }) intelCautionTelegramEnabled: boolean;
  /** Min minutes between scheduler checks per account (2–60). */
  @Prop({ default: 5 }) intelCautionTelegramIntervalMin: number;
  /** Min minutes before repeat send for same risk snapshot (5–120). */
  @Prop({ default: 15 }) intelCautionTelegramCooldownMin: number;
  @Prop({ default: 0.5 }) weightTechnical: number;
  @Prop({ default: 0.3 }) weightNews: number;
  @Prop({ default: 0.2 }) weightSocial: number;
  /** When learned_strategies exist, only BUY/SELL if live chart matches a stored journal strategy */
  @Prop({ default: true }) learnedStrategyAlertsEnabled: boolean;
  @Prop({ default: 1 }) learnedStrategyMinOccurrence: number;

  /** SL trail: at TP1 the SL moves to the entry, for alert replies and MT5 trades (which also close half). Missing = off. */
  @Prop() slTrail?: boolean;

  /** Place MT5 orders when a new Fusion BUY/SELL alert is created. */
  @Prop({ default: false }) mt5AutoTradeEnabled?: boolean;

  /** A trade for every alert, also while an earlier Fusion trade of the same side runs. Missing = one per side. */
  @Prop() mt5AutoTradeEveryAlert?: boolean;

  @Prop({ type: [TelegramAutoTradeAccountRow], default: [] })
  mt5AutoTradeAccounts?: TelegramAutoTradeAccountRow[];

  @Prop({ default: 3 }) mt5AutoTradeEntryTolerancePoints?: number;

  /** When true, broker TP omitted until ladder/trail (profit protect manages exits). */
  @Prop({ default: true }) mt5AutoTradeOmitTakeProfit?: boolean;

  /**
   * IST-day minimum closed+floating P&L (USD) — floor only; new entries are not blocked when met.
   * 0 = off.
   */
  @Prop({ default: 0, min: 0 }) mt5AutoTradeDailyMinProfitUsd?: number;

  /** Close Fusion losers when P&L is within this USD band above min profit (after min met). 0 = auto (~10% of min). */
  @Prop({ default: 0, min: 0 }) mt5AutoTradeDailyMinProfitApproachUsd?: number;

  @Prop({ type: [FusionMt5DailyGateRow], default: [] })
  mt5AutoTradeDailyGate?: FusionMt5DailyGateRow[];
}

export type AlertSettingsDocument = HydratedDocument<AlertSettingsDoc>;
export const AlertSettingsSchema = SchemaFactory.createForClass(AlertSettingsDoc);