import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { StrategyId, STRATEGY_IDS } from '../strategies/strategy.types';
import { SHARED_EXIT_MODES, type SharedExitMode } from '../strategies/shared-exit';
import { ManagedTradePlan } from './auto-trade-trailing.util';
import type { PyramidSetup } from './auto-trade-pyramid.util';
import { TelegramWatchEntry } from './telegram-watch.types';
import type { IchimokuState } from './ichimoku-auto-trade';
import type { PdLimitOrderRecord } from '../liquidity-sweep-fvg/pd-limit-orders';

export type AutoTradeDocument = HydratedDocument<AutoTradeSession>;
export type AutoTradeSignal = 'BUY' | 'SELL' | 'HOLD';

export type AutoTradeLogKind = 'START' | 'STOP' | 'OPEN' | 'CLOSE' | 'SIGNAL' | 'ERROR' | 'INFO';

export interface AutoTradeLogEntry {
  at: Date;
  kind: AutoTradeLogKind;
  message: string;
}

@Schema({ timestamps: true, collection: 'autoTradeSessions', versionKey: false })
export class AutoTradeSession {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ default: false, required: true })
  enabled!: boolean;

  @Prop({ required: true, trim: true, maxlength: 32 })
  symbol!: string;

  @Prop({ required: true, min: 0.01, max: 100 })
  volume!: number;

  @Prop({ type: String, required: true, enum: STRATEGY_IDS, default: 'AI_MOMENTUM' })
  strategyId!: StrategyId;

  /** @deprecated Migrated into `telegramWatchStrategies`. */
  @Prop({ type: String, enum: STRATEGY_IDS })
  telegramStrategyId?: StrategyId;

  /** Additional Telegram-only strategies while primary MT5+Telegram keeps running. */
  @Prop({ type: SchemaTypes.Mixed, default: [] })
  telegramWatchStrategies!: TelegramWatchEntry[];

  @Prop({ type: SchemaTypes.Mixed, default: {} })
  strategyParams!: Record<string, number>;

  @Prop({ type: SchemaTypes.Mixed })
  telegramStrategyParams?: Record<string, number>;

  /** Minutes (1, 5, 15, …) or MT5 bar enums (H1=16385, H4=16388, D1=16408). */
  @Prop({ min: 1, max: 200_000, default: 5 })
  timeframe!: number;

  @Prop({ min: 1, max: 200_000 })
  telegramTimeframe?: number;

  @Prop({ required: true, min: 0.01, max: 5, default: 0.05 })
  movePercent!: number;

  @Prop({ min: 0 })
  referenceAsk?: number;

  @Prop({ min: 0 })
  lastBid?: number;

  @Prop({ min: 0 })
  lastAsk?: number;

  @Prop({ type: String, enum: ['BUY', 'SELL', 'HOLD'] })
  lastSignal?: AutoTradeSignal;

  @Prop({ type: Date })
  lastSignalAt?: Date;

  @Prop({ type: String, enum: ['BUY', 'SELL', 'HOLD'] })
  telegramLastSignal?: AutoTradeSignal;

  @Prop({ type: Date })
  telegramLastSignalAt?: Date;

  @Prop({ type: Date })
  lastTradeAt?: Date;

  /** Last successful MT5 open — entry cooldown uses this (closes update lastTradeAt only). */
  @Prop({ type: Date })
  lastEntryAt?: Date;

  @Prop()
  lastOrderTicket?: number;

  @Prop({ type: String, enum: ['BUY', 'SELL'] })
  lastPaperSignal?: 'BUY' | 'SELL';

  @Prop({ trim: true, maxlength: 80 })
  lastPaperExecutionId?: string;

  /** Tickets opened by this auto-trade session (manual MT5 trades are never closed by the bot). */
  @Prop({ type: [Number], default: [] })
  managedTickets!: number[];

  @Prop({ default: 0, min: 0 })
  tradesToday!: number;

  @Prop({ trim: true, maxlength: 10 })
  tradesDayKey?: string;

  /** IST YYYY-MM-DD — day 1 of the $100→$1000 challenge (SMC_GOLD_CHALLENGE). */
  @Prop({ trim: true, maxlength: 10 })
  challengeStartDateIst?: string;

  @Prop({ trim: true, enum: ['100_1000', '500_5000', '1000_10000'], default: '100_1000' })
  challengeTier?: string;

  @Prop({ trim: true, maxlength: 10 })
  challengeDayKey?: string;

  @Prop({ default: 0, min: 0, max: 10 })
  challengeOpensToday!: number;

  @Prop({ trim: true, maxlength: 240 })
  lastError?: string;

  /** Set when MT5 disconnect pauses the session (resume on reconnect). */
  @Prop({ default: false })
  brokerPausePending?: boolean;

  @Prop({ min: 0, max: 5000, default: 5 })
  stopLossPoints!: number;

  @Prop({ min: 0, max: 5000, default: 10 })
  takeProfitPoints!: number;

  @Prop({ min: 0, max: 5000, default: 20 })
  takeProfit2Points!: number;

  /** 0 = use strategy TP3 (or catalog default when no structural signal). */
  @Prop({ min: 0, max: 5000, default: 0 })
  takeProfit3Points!: number;

  @Prop({ min: 0, max: 500, default: 2 })
  trailBufferPoints!: number;

  @Prop({ default: true })
  enableTargetTrailing!: boolean;

  /** Backtest exits: broker SL locks this % of peak open profit (default 50). */
  @Prop({ min: 1, max: 99, default: 50 })
  trailPeakLockPct!: number;

  /** Point step trail: favorable move (pts) per trigger. 0 = use peak % instead. */
  @Prop({ min: 0, max: 500, default: 0 })
  trailStepTriggerPoints!: number;

  /** Point step trail: SL shift (pts) per trigger from opening stop. */
  @Prop({ min: 0, max: 500, default: 0 })
  trailStepSlPoints!: number;

  /** On retrace after peak ≥ lock-peak, SL books at least this many pts from entry. 0 = off. */
  @Prop({ min: 0, max: 500, default: 0 })
  trailMinProfitLockPoints!: number;

  /** Peak MFE (pts) required before retrace can trigger min profit lock. */
  @Prop({ min: 0, max: 500, default: 0 })
  trailMinProfitLockPeakPoints!: number;

  /** Enables pyramid add-ons up to pyramidMaxLayers total entries; layer 1 keeps strategy SL. */
  @Prop({ default: false })
  enablePyramidLayers!: boolean;

  /** Total pyramid entries allowed, including the initial strategy entry. */
  @Prop({ min: 1, max: 10, default: 10 })
  pyramidMaxLayers!: number;

  /** Favorable move (pts) from last layer entry before the next pyramid add. Default 3. */
  @Prop({ min: 0.01, max: 500, default: 3 })
  pyramidStepPoints!: number;

  @Prop({ type: SchemaTypes.Mixed })
  pyramidSetup?: PyramidSetup;

  /** How a trade ends (shared-exit.ts), the same choice as in the backtest. */
  @Prop({ type: String, enum: SHARED_EXIT_MODES })
  exitMode?: SharedExitMode;

  /** FVG + IFVG and Gold Scalp: the last setup entered (LiveSignalEvaluation.alertKey). */
  @Prop()
  lastSetupKey?: string;

  @Prop({ type: SchemaTypes.Mixed, default: [] })
  managedTradePlans!: ManagedTradePlan[];

  @Prop({ type: SchemaTypes.Mixed })
  reentryWatch?: {
    side: 'BUY' | 'SELL';
    entryPrice: number;
    symbol: string;
    stopLoss?: number;
    takeProfit?: number;
    takeProfit1?: number;
    takeProfit2?: number;
    takeProfit3?: number;
    /** Same key as LiveSignalEvaluation.alertKey (dedupe Telegram + one entry per setup). */
    alertKey?: string;
    source?: 'profit_protect' | 'ema' | 'loss_guard';
    /** source 'loss_guard': flat after an early exit, waiting to re-enter (see loss-guard.util.ts). */
    lossGuard?: {
      exitPrice: number;
      stopLoss: number;
      /** After a profit book closed a re-entry in full: re-enter only past this peak. */
      reentryLevel?: number;
      /** Worst price since the exit, for the AI re-entry bounce. */
      worstSinceExit?: number;
      takeProfit?: number;
      exitedAt: Date;
      backSince?: Date;
      cycles: number;
    };
  };

  /** Close at market when floating profit reaches this amount (account currency). 0 = disabled. */
  @Prop({ min: 0, max: 1_000_000, default: 0 })
  takeProfitMoney!: number;

  /** Multi-entry growth plan: min $/trade book, equity-based lot, parallel slots (off by default). */
  @Prop({ default: false })
  enableCapitalGrowthMode!: boolean;

  @Prop({ min: 0.01, max: 10_000, default: 1 })
  capitalGrowthMinProfitUsd!: number;

  @Prop({ min: 1, max: 20, default: 5 })
  capitalGrowthMaxOpen!: number;

  @Prop({ min: 0.01, max: 100, default: 0.01 })
  capitalGrowthBaseLot!: number;

  /** Raise lot from broker equity tiers (challenge table). Off = always use base lot. */
  @Prop({ default: false })
  capitalGrowthEquityLotTiers!: boolean;

  /** Algo-style: refill flat slots on short interval + momentum robot when full scan is HOLD. */
  @Prop({ default: true })
  capitalGrowthContinuousEntry!: boolean;

  /** MRPC growth: close all bot legs when live M5 opposes basket (debounced). */
  @Prop({ default: true })
  capitalGrowthAutoFlip!: boolean;

  @Prop({
    type: {
      fromSide: { type: String, enum: ['BUY', 'SELL'] },
      toSide: { type: String, enum: ['BUY', 'SELL'] },
      since: { type: Date },
    },
    _id: false,
  })
  capitalGrowthFlipWatch?: { fromSide: 'BUY' | 'SELL'; toSide: 'BUY' | 'SELL'; since: Date };

  /** Retrace partial close after min MFE (profitProtectMinPoints). Off when false. */
  @Prop({ default: false })
  enableProfitProtect!: boolean;

  /** Legacy min MFE in price points (used only if opening SL risk is unknown). Prefer profitProtectMinRiskPct. */
  @Prop({ min: 0, max: 500, default: 0 })
  profitProtectMinPoints!: number;

  /** Min favorable move = this % of initial SL risk (1R) before profit-protect can book (default 50). */
  @Prop({ min: 1, max: 99, default: 50 })
  profitProtectMinRiskPct!: number;

  /** Peak→entry giveback % that triggers a book (default 50 = halfway back from peak). */
  @Prop({ min: 1, max: 99, default: 50 })
  profitProtectRetracePct!: number;

  /** Open position % to close at each profit-protect book (default 50). */
  @Prop({ min: 1, max: 99, default: 50 })
  profitProtectBookPct!: number;

  /** Deeper peak giveback % that closes the remainder (Telegram-style). 0 = disabled. */
  @Prop({ min: 0, max: 99, default: 0 })
  profitProtectFullCloseRetracePct!: number;

  @Prop({ default: false })
  profitProtectReEntryEnabled!: boolean;

  @Prop({ min: 0.1, max: 500, default: 10 })
  profitProtectReEntrySlPoints!: number;

  /** 0 = unlimited profit-protect re-entry cycles. */
  @Prop({ min: 0, max: 99, default: 0 })
  profitProtectMaxCycles!: number;

  /** Loss guard: close early when price goes this far past the entry (pips), re-enter when it returns. */
  @Prop({ default: false })
  lossGuardEnabled!: boolean;

  @Prop({ min: 1, max: 100000, default: 30 })
  lossGuardBufferPips!: number;

  /** 'usd' = lossGuardBufferUsd per 0.01 lot. No default: older sessions stay on pips. */
  @Prop({ type: String, enum: ['pips', 'usd'] })
  lossGuardBufferMode?: 'pips' | 'usd';

  @Prop({ min: 0.01, max: 100000, default: 1 })
  lossGuardBufferUsd?: number;

  @Prop({ min: 3, max: 600, default: 10 })
  lossGuardReEntryDelaySec!: number;

  /** Loss guard AI re-entry: re-enter early between the SL and X when the Fusion direction agrees. */
  @Prop({ default: false })
  lossGuardAiReentry?: boolean;

  @Prop({ min: 0.1, max: 5000, default: 5 })
  lossGuardAiSlPoints?: number;

  @Prop({ min: 1, max: 10, default: 5 })
  lossGuardAiMinScore?: number;

  @Prop({ default: false })
  closeOnOppositeSignal!: boolean;

  /** Telegram signal + TP reply thread (EMA 200 / Gold Scalp). */
  @Prop({ default: false })
  telegramAlertsEnabled!: boolean;

  @Prop({ trim: true, maxlength: 32 })
  telegramChatId?: string;

  /** Its Telegram alerts were moved to Forex Strategies (once) and switched off here. */
  @Prop({ default: false })
  forexAlertsMigrated?: boolean;

  @Prop({ trim: true, maxlength: 120 })
  lastTelegramAlertKey?: string;

  @Prop({ type: SchemaTypes.Mixed, default: [] })
  telegramAlertThreads!: Array<Record<string, unknown>>;

  /** Closed / open alert rows for daily Telegram report (backtest-style). */
  @Prop({ type: SchemaTypes.Mixed, default: [] })
  telegramAlertRecords!: Array<Record<string, unknown>>;

  @Prop({ default: true })
  telegramDailyReportEnabled!: boolean;

  @Prop({ trim: true, maxlength: 16 })
  lastTelegramDailyReportDay?: string;

  @Prop({ min: 1, max: 500, default: 30 })
  closeSlippage!: number;

  @Prop({ type: Date })
  lastRunAt?: Date;

  @Prop({
    type: [
      {
        at: { type: Date, required: true },
        kind: { type: String, required: true, maxlength: 16 },
        message: { type: String, required: true, maxlength: 280 },
      },
    ],
    default: [],
  })
  activityLog!: AutoTradeLogEntry[];

  /** PDH_PDL_FVG_FIB logic version the session was last saved with (older sessions are disabled once for review). */
  @Prop({ min: 0, max: 1000 })
  pdLogicVersion?: number;

  /** PDH_PDL_FVG_FIB broker/paper limit orders (latest 50). */
  @Prop({ type: SchemaTypes.Mixed, default: [] })
  pdLimitOrders!: PdLimitOrderRecord[];

  /** ICHIMOKU_CLOUD: the last candle checked, today's entries and the open trade (ichimoku-auto-trade.ts). */
  @Prop({ type: SchemaTypes.Mixed })
  ichimoku?: IchimokuState;

  /** GOLD_EMA_40_75: the same record for its own trades (gold-ema-auto-trade.ts). */
  @Prop({ type: SchemaTypes.Mixed })
  goldEma?: IchimokuState;
}

export const AutoTradeSessionSchema = SchemaFactory.createForClass(AutoTradeSession);
AutoTradeSessionSchema.index({ ownerId: 1, accountId: 1 }, { unique: true });
