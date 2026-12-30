import { enforceReentryStop, planReentryStop, reentryStopProblem, type EnforcedStop, type ReentryStop } from '../brokers/reentry-stop.util';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { StrategyAccessService } from '../access/strategy-access.service';
import { STRATEGY_OFF } from '../access/strategy-access.util';
import { BrokerAccount, BrokerAccountDocument } from '../brokers/broker-account.schema';
import { BrokerAccountService } from '../brokers/broker-account.service';
import {
  lossGuardDistance,
  lossGuardLevels,
  lossGuardReentryBookVolume,
  lossGuardReentryShouldBook,
  lossGuardShouldExit,
  lossGuardStopStillWide,
  lossGuardWaitDecision,
  lossGuardWantsAiScore,
  normalizeLossGuard,
} from './loss-guard.util';
import { FusionDirectionService } from '../fusion-agent/direction/fusion-direction.service';
import { peakFavorableFromMark } from '../strategies/half-profit-trail.util';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { ExecutionService } from '../execution/execution.service';
import { StrategyAssignment } from '../strategies/strategy-assignment.schema';
import { defaultAutoTradeTimeframe, isCandlestickCatalogStrategy, mergeStrategyParams } from '../strategies/strategy-catalog';
import { isGoldScalpStrategyId } from '../strategies/gold-scalp-family.util';
import { evaluateStrategyLive } from '../strategies/live-strategy-evaluation';
import { PD_SWEEP_FVG_LOGIC_VERSION } from '../liquidity-sweep-fvg/pd-limit-orders';
import { runPdLimitCycle } from '../liquidity-sweep-fvg/pd-limit-order.runner';
import { isSmcGoldStrategy } from '../strategies/smc/smc-strategy.util';
import { isFxSpotSessionOpen, istCalendarDate } from '../strategies/strategy-ist-calendar.util';
import { ICHIMOKU_ID } from '../strategies/ichimoku-cloud.strategy';
import { isPdFvgStrategyId, isStrategyId, LiveSignalEvaluation, PriceBar, StrategyId, StrategyParams, utcDayKey } from '../strategies/strategy.types';
import { PD_MID_SWEEP_ID } from '../strategies/pd-mid-sweep.strategy';
import { FVG_IFVG_ID } from '../strategies/fvg/fvg-ifvg.strategy';
import { GOLD_EMA_ID, GOLD_EMA_TIMEFRAME, goldEmaStopPoints, goldEmaStopProblem } from '../strategies/gold-ema.strategy';
import { GOLD_EMA_ENGINE } from './gold-ema-auto-trade';
import { ICHIMOKU_ENGINE, runIchimokuCycle, STEP_TRIES, type IchimokuState } from './ichimoku-auto-trade';
import { AutoTradeBrokerSyncService } from './auto-trade-broker-sync.service';
import { BillingService } from '../billing/billing.service';
import { PushNotificationService } from '../notifications/push-notification.service';
import { SymbolAccessService } from '../symbols/symbol-access.service';
import { AutoTradeSession, AutoTradeDocument, AutoTradeLogKind, AutoTradeSignal } from './auto-trade.schema';
import { UpdateAutoTradeDto } from './dto/update-auto-trade.dto';
import { mergeTelegramChatIdForSave } from '../telegram-group-signals/telegram-chat-id.util';
import { nowOnBarClock } from '../strategies/bar-time.util';
import { MT5_TF, MT5_TF_SECONDS } from '../strategies/mt5-timeframes';
import { sharedExitMode, stopTooClose, usesSharedExit } from '../strategies/shared-exit';
import { SHARED_LIVE_BARS } from '../strategies/shared-live';
import { SL_TRAIL_PARAM, slTrailOn } from '../strategies/sl-trail';
import { completedBars } from '../strategies/smc/smc-detect';
import { entryWindowSeconds, followAtrTrail, followPeakTrail, planAtFill, planTarget, sharedEntry, stepReached } from './shared-exit-auto-trade';
import {
  challengeBlocksNewEntry,
  challengeStartBalance,
  challengeStopLossFromEntry,
  challengeTierLabel,
  CHALLENGE_MAX_OPENS_PER_DAY,
  CHALLENGE_SL_PRICE_POINTS,
  evaluateChallengeRuntime,
  istCalendarDayKey,
  usesGold1000Challenge,
  type ChallengeRuntimeSnapshot,
} from './gold-1000-challenge.util';
import {
  applyCapitalGrowthRuntime,
  capitalGrowthActive,
  capitalGrowthAllowsConcurrentEntries,
  capitalGrowthAutoFlipEnabled,
  capitalGrowthCanAddEntry,
  capitalGrowthContinuousEntryEnabled,
  capitalGrowthMaxOpen,
  CAPITAL_GROWTH_AUTO_FLIP_CONFIRM_MS,
  mergeCapitalGrowthDefaultsForSave,
  resolveCapitalGrowthEquityUsd,
  resolveCapitalGrowthOrderLot,
  resolveCapitalGrowthMoneyTarget,
} from './capital-growth.util';
import { isOppositeSignal } from './auto-trade-risk.util';
import {
  isAutoTradeOrderComment,
  isManualTradeOrderComment,
  AUTO_TRADE_ORDER_COMMENT,
} from './auto-trade-order.constants';
import {
  adoptManualSessionTickets,
  appendManagedTicket,
  isBotOpenedAutoTradePosition,
} from './auto-trade-session-positions.util';
import {
  classifyBrokerExit,
  levelHits,
  noteFavorablePrice,
  partialCloseVolume,
  positionCloseMarkPrice,
  profitProtectLevel,
  resolveProfitProtectMinMfe,
  shouldBookProfitProtect,
  shouldFullCloseProfitProtect,
} from './profit-protect.util';
import { istPeriodStart, TradeJournalService } from './trade-journal.service';
import { TelegramAlertService, TelegramAlertThread } from './telegram-alert.service';
import { TelegramWatchEntry } from './telegram-watch.types';
import { telegramAlertsSupported } from './telegram-support.util';
import {
  applyTelegramHit,
  buildTelegramDailyReportSvg,
  createTelegramAlertRecord,
  summarizeTelegramAlertsToday,
  dailyReportCaption,
  dailyReportCaptionHtml,
  telegramReportLots,
  istHourMinute,
  istTimeLabel,
  previousIstCalendarDate,
  summarizeTelegramDay,
  svgToPngBuffer,
  type TelegramAlertFeedItem,
  type TelegramAlertRecord,
  type TelegramAlertWatchLane,
  type TelegramAlertsFeed,
} from './telegram-daily-report.util';
import {
  computeLadderTrailUpdate,
  createManagedTradePlan,
  createStructuralManagedTradePlan,
  findManagedTradePlan,
  mergeLiveStrategyParams,
  mergeSessionTradeLevels,
  reanchorStopsToMarket,
  stopsValidForBroker,
  resolveAutoTradeRisk,
  resolveLevelEntryPrice,
  syncManagedTradePlans,
  type ManagedTradePlan,
} from './auto-trade-trailing.util';
import { computePointStepTrailUpdate } from './point-step-trail.util';
import {
  defaultScalpTrailStepOnSave,
  isScalpingStrategyId,
  resolvePointStepTrailForSession,
  resolveEntryCooldownMs,
  resolveScalpPeakLockPct,
} from '../strategies/scalping-strategy.util';
import { NewsRiskFilterService } from '../news';
import { readXauusdMrpcScalpConfig } from '../strategies/xauusd-mrpc-scalp/xauusd-mrpc-scalp.config';
import {
  diagnoseMrpcRobotRejection,
  evaluateXauusdMrpcScalpRobotFlat,
  loadXauusdMrpcScalpBarSet,
  resolveLiveM5TradeSide,
} from '../strategies/xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import type { XauusdMrpcScalpStructuredSignal } from '../strategies/xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';
import {
  evaluateMrpcSwingTelegramWatch,
} from '../strategies/xauusd-mrpc-swing/xauusd-mrpc-swing.strategy';
import {
  isXauusdMrpcStrategyId,
  isXauusdMrpcSwingStrategyId,
  mrpcSwingChartTimeframe,
} from '../strategies/xauusd-mrpc-family.util';
import {
  createPyramidSetup,
  pyramidFavorableStepReached,
  pyramidLayerStopLoss,
  pyramidVolumeForLayer,
  resolvePyramidStepPoints,
  resolvePyramidMaxLayers,
  recoverPyramidSetup,
} from './auto-trade-pyramid.util';
import { RangeTradingService } from '../range-trading/range-trading.service';
import { ZoneBasketService } from '../zone-basket/zone-basket.service';
import { isMetaRpcHistoryNotReadyError, isMetaRpcTickUnavailableError } from '../brokers/metarpc-tick.util';
import { symbolsMatch } from '../zone-basket/zone-basket-reconcile.util';
import { isBasketMultiEntryStrategy } from '../strategies/basket-strategy.util';
import { resolveZoneBasketParams } from '../strategies/zone-basket.strategy';
import { CandlePatternService } from '../candle-pattern/candle-pattern.service';

const MAX_ACTIVITY_LOG = 60;
const TRADE_DONE_CODE = 10009;
const TRADE_NO_CHANGES_CODE = 10025;

/**
 * Signal alerts of auto trade moved to Forex Strategies. Off unless AUTO_TRADE_TELEGRAM_ALERTS=true (a way back);
 * read on each call because the .env is loaded after this file.
 */
const autoTradeTelegramAlerts = () => process.env.AUTO_TRADE_TELEGRAM_ALERTS === 'true';

function isUnchangedStops(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('TRADE_RETCODE_NO_CHANGES') || message.includes('10025');
}

function stopsAlreadyMatch(
  position: { stopLoss?: number; takeProfit?: number },
  plan: { stopLoss: number; takeProfit2: number },
  slOnlyBroker?: boolean,
): boolean {
  const slOk = nearPrice(position.stopLoss, plan.stopLoss);
  if (slOnlyBroker) {
    return slOk && (position.takeProfit === undefined || position.takeProfit <= 0);
  }
  return slOk && nearPrice(position.takeProfit, plan.takeProfit2);
}

function nearPrice(left?: number, right?: number): boolean {
  if (left === undefined || right === undefined || left <= 0 || right <= 0) return false;
  return Math.abs(left - right) < 0.0001;
}

function isMongoVersionConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'VersionError'
    || error.message.includes('No matching document found for id');
}

@Injectable()
export class AutoTradeService {
  private readonly logger = new Logger(AutoTradeService.name);
  private running = false;
  private growthScanRunning = false;
  /** One runSession at a time per session id (scheduler + save trigger + Telegram /run). */
  private readonly sessionRunTail = new Map<string, Promise<void>>();

  constructor(
    @InjectModel(AutoTradeSession.name) private readonly sessions: Model<AutoTradeSession>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly brokerAccounts: BrokerAccountService,
    private readonly connections: MetaRpcConnectionService,
    private readonly journal: TradeJournalService,
    private readonly executions: ExecutionService,
    @InjectModel(StrategyAssignment.name) private readonly assignments: Model<StrategyAssignment>,
    private readonly telegram: TelegramAlertService,
    private readonly rangeTrading: RangeTradingService,
    private readonly zoneBasket: ZoneBasketService,
    private readonly candlePattern: CandlePatternService,
    private readonly brokerSync: AutoTradeBrokerSyncService,
    private readonly billing: BillingService,
    private readonly newsRisk: NewsRiskFilterService,
    private readonly pushNotify: PushNotificationService,
    private readonly symbolAccess?: SymbolAccessService,
    @Optional() private readonly fusionDirections?: FusionDirectionService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  private async resolveXauusdScalpNewsStatus(
    ownerId: string,
    session?: AutoTradeDocument,
  ): Promise<XauusdMrpcScalpStructuredSignal['newsStatus']> {
    const cfg = readXauusdMrpcScalpConfig();
    const growthRelaxed = Boolean(session && capitalGrowthActive(session));
    if (!cfg.newsFilterEnabled) return 'CLEAR';
    try {
      const decision = await this.newsRisk.evaluateForOwner(ownerId);
      if (decision.status === 'TRADING_BLOCKED') {
        if (growthRelaxed) return 'WARNING';
        return 'BLOCKED';
      }
      if (decision.status === 'NEWS_WARNING') return 'WARNING';
      return 'CLEAR';
    } catch (error) {
      this.logger.warn(`MRPC scalp news status unknown: ${error instanceof Error ? error.message : error}`);
      return growthRelaxed ? 'WARNING' : 'UNKNOWN';
    }
  }

  telegramSyncSnapshot(ownerId: string, accountId?: string) {
    const owner = new Types.ObjectId(ownerId);
    const filter: Record<string, unknown> = { ownerId: owner };
    if (accountId && isValidObjectId(accountId)) {
      filter.accountId = new Types.ObjectId(accountId);
    }
    return this.sessions
      .find(filter)
      .sort({ updatedAt: -1 })
      .limit(accountId ? 1 : 12)
      .exec()
      .then((rows) => ({
        syncedAt: new Date().toISOString(),
        sessions: rows.map((session) => {
          const base = this.toPublicSession(session);
          return {
            id: base.id,
            accountId: base.accountId,
            enabled: base.enabled,
            telegramAlertsEnabled: base.telegramAlertsEnabled,
            telegramAlertsSentToday: base.telegramAlertsSentToday,
            telegramAlertsToday: base.telegramAlertsToday,
            telegramWatchStrategies: base.telegramWatchStrategies,
            activityLog: (base.activityLog ?? []).slice(0, 40),
            lastRunAt: base.lastRunAt,
            lastSignal: base.lastSignal,
            lastError: base.lastError,
          };
        }),
      }));
  }

  async listTelegramAlerts(
    ownerId: string,
    opts: { dayKey?: string; strategyId?: StrategyId } = {},
  ) {
    const dayKey = opts.dayKey?.trim() || istCalendarDate(Math.floor(Date.now() / 1000));
    const owner = new Types.ObjectId(ownerId);
    const sessions = await this.sessions.find({ ownerId: owner }).sort({ updatedAt: -1 }).exec();
    const accountIds = [
      ...new Set(sessions.map((row) => String(row.accountId))),
    ].filter((id) => isValidObjectId(id));
    const accounts = accountIds.length
      ? await this.accounts.find({ _id: { $in: accountIds.map((id) => new Types.ObjectId(id)) } }).lean().exec()
      : [];
    const accountById = new Map(
      accounts.map((row) => [
        String(row._id),
        {
          displayName: row.displayName,
          brokerName: row.brokerName ?? 'MT5',
          accountLogin: row.accountLogin ?? '—',
        },
      ]),
    );
    const labelFor = (accountId: string) => {
      const row = accountById.get(accountId);
      if (!row) return `Account …${accountId.slice(-6)}`;
      const title = row.displayName?.trim() || row.brokerName;
      return `${title} · ${row.accountLogin}`;
    };

    const allRecords: TelegramAlertRecord[] = [];
    const lanes: TelegramAlertWatchLane[] = [];
    for (const session of sessions) {
      allRecords.push(...this.recordsFromSession(session));
      if (!this.sessionHasTelegramLanes(session)) continue;
      const accountId = String(session.accountId);
      const accountLabel = labelFor(accountId);
      const dayCounts = this.telegramAlertCountsToday(session);
      const tradeId = session.strategyId ?? 'AI_MOMENTUM';
      if (session.telegramAlertsEnabled && this.telegram.supportsStrategy(tradeId)) {
        lanes.push({
          strategyId: tradeId,
          role: 'primary',
          accountId,
          accountLabel,
          symbol: session.symbol,
          alertsEnabled: true,
          lastSignal: session.telegramLastSignal ?? session.lastSignal,
          alertsToday: dayCounts.get(tradeId) ?? 0,
        });
      }
      for (const watch of this.normalizedWatches(session)) {
        if (!this.telegram.supportsStrategy(watch.strategyId)) continue;
        lanes.push({
          strategyId: watch.strategyId,
          role: 'addon',
          accountId,
          accountLabel,
          symbol: session.symbol,
          alertsEnabled: this.watchAlertsOn(watch),
          lastSignal: watch.lastSignal,
          alertsToday: dayCounts.get(watch.strategyId) ?? 0,
        });
      }
    }

    const availableDays = [...new Set(allRecords.map((row) => row.dayKey))]
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 31);

    const alerts: TelegramAlertFeedItem[] = [];
    for (const session of sessions) {
      const accountId = String(session.accountId);
      const accountLabel = labelFor(accountId);
      for (const record of this.recordsFromSession(session)) {
        if (record.dayKey !== dayKey) continue;
        if (opts.strategyId && record.strategyId !== opts.strategyId) continue;
        alerts.push({
          strategyId: record.strategyId,
          symbol: record.symbol,
          side: record.side,
          entry: record.entry,
          stopLoss: record.stopLoss,
          tp1: record.tp1,
          timeIst: record.timeIst,
          key: record.key,
          exit: record.exit,
          messageId: record.messageId,
          openedAt: record.openedAt,
          accountId,
          accountLabel,
          sessionId: session.id,
        });
      }
    }
    alerts.sort((a, b) => b.openedAt - a.openedAt);

    const byStrategyMap = new Map<StrategyId, typeof alerts>();
    for (const alert of alerts) {
      const bucket = byStrategyMap.get(alert.strategyId) ?? [];
      bucket.push(alert);
      byStrategyMap.set(alert.strategyId, bucket);
    }
    const byStrategy = [...byStrategyMap.entries()]
      .map(([strategyId, items]) => ({
        strategyId,
        count: items.length,
        alerts: items,
      }))
      .sort((a, b) => b.count - a.count || a.strategyId.localeCompare(b.strategyId));

    const deliveryChatId = this.telegram.resolveChatId(
      sessions.find((row) => row.telegramChatId?.trim())?.telegramChatId,
    ) || this.telegram.resolveChatId();

    const payload: TelegramAlertsFeed = {
      dayKey,
      telegramConfigured: this.telegram.isConfigured(),
      deliveryChatId: deliveryChatId || undefined,
      availableDays,
      lanes,
      byStrategy,
      alerts,
    };
    return payload;
  }

  async list(ownerId: string) {
    await this.pauseAutoTradeForUnconnectedBrokers(ownerId);
    const owner = new Types.ObjectId(ownerId);
    await this.sessions.updateMany(
      {
        ownerId: owner,
        $or: [{ enableTargetTrailing: { $exists: false } }, { enableTargetTrailing: null as unknown as boolean }],
      },
      { $set: { enableTargetTrailing: true } },
    );
    const rows = await this.sessions.find({ ownerId: owner }).sort({ updatedAt: -1 }).exec();
    return Promise.all(rows.map(async (session) => this.toPublicSessionWithLive(session)));
  }

  async upsert(ownerId: string, input: UpdateAutoTradeDto) {
    if (isCandlestickCatalogStrategy(input.strategyId)) {
      throw new BadRequestException(
        'Candlestick strategies use the Candlestick engine (pattern alerts), not MT5 auto-trade. '
        + 'Open Candlestick strategies, set account + Telegram chat, and enable the pattern.',
      );
    }
    await this.findOwnedAccount(ownerId, input.accountId);
    // A disabled symbol cannot be started (MT5 or Telegram alerts); a save that turns both off is still allowed.
    if (input.enabled !== false || input.telegramAlertsEnabled === true) {
      await this.symbolAccess?.assertTradeAllowed(ownerId, input.symbol);
      await this.rules?.assertStrategy(ownerId, 'FOREX', input.strategyId);
    }
    const previous = await this.sessions.findOne({
      ownerId: new Types.ObjectId(ownerId),
      accountId: new Types.ObjectId(input.accountId),
    }).exec();

    const mt5Running = Boolean(previous?.enabled);
    const formIsTelegramDraft = mt5Running && Boolean(previous && previous.strategyId !== input.strategyId);
    let tradeStrategyId = input.strategyId;
    if ((input.preserveRuntime || input.activateTelegramOnly) && mt5Running && previous) {
      tradeStrategyId = previous.strategyId;
    }

    const params = mergeStrategyParams(tradeStrategyId, {
      // Quick start/stop and older apps send no parameters: the user's Ichimoku, Gold EMA, FVG and Gold Scalp settings must not go back to the defaults.
      ...(input.params ?? ((tradeStrategyId === ICHIMOKU_ID || tradeStrategyId === GOLD_EMA_ID || tradeStrategyId === FVG_IFVG_ID || usesSharedExit(tradeStrategyId)) && previous?.strategyId === tradeStrategyId ? previous.strategyParams : {})),
      // The SL trail switch stays as the user left it, for every strategy.
      ...(!input.params && previous?.strategyId === tradeStrategyId && slTrailOn(previous?.strategyParams) ? { [SL_TRAIL_PARAM]: 1 } : {}),
      ...(input.movePercent !== undefined ? { movePercent: input.movePercent } : {}),
      ...(input.stopLossPoints !== undefined ? { stopLossPoints: input.stopLossPoints } : {}),
      ...(input.takeProfitPoints !== undefined ? { takeProfitPoints: input.takeProfitPoints } : {}),
      ...(input.takeProfit2Points !== undefined ? { takeProfit2Points: input.takeProfit2Points } : {}),
      ...(input.takeProfit3Points !== undefined ? { takeProfit3Points: input.takeProfit3Points } : {}),
      ...(input.trailBufferPoints !== undefined ? { trailBufferPoints: input.trailBufferPoints } : {}),
    }) as StrategyParams;
    const stopProblem = goldEmaStopProblem(tradeStrategyId, params);
    if (stopProblem) throw new BadRequestException(stopProblem);

    if (input.activateTelegramOnly && !autoTradeTelegramAlerts()) {
      throw new BadRequestException('Telegram alerts are on the Forex Strategies page now.');
    }
    // With alerts moved to Forex Strategies, another form strategy no longer becomes a Telegram add-on.
    const addWatchId = autoTradeTelegramAlerts()
      ? input.telegramStrategyId ?? (formIsTelegramDraft || input.activateTelegramOnly ? input.strategyId : undefined)
      : undefined;
    const addWatchParams = addWatchId
      ? (mergeStrategyParams(addWatchId, {
        ...input.params,
        ...(input.stopLossPoints !== undefined ? { stopLossPoints: input.stopLossPoints } : {}),
        ...(input.takeProfitPoints !== undefined ? { takeProfitPoints: input.takeProfitPoints } : {}),
        ...(input.takeProfit2Points !== undefined ? { takeProfit2Points: input.takeProfit2Points } : {}),
        ...(input.takeProfit3Points !== undefined ? { takeProfit3Points: input.takeProfit3Points } : {}),
        ...(input.trailBufferPoints !== undefined ? { trailBufferPoints: input.trailBufferPoints } : {}),
      }) as StrategyParams)
      : undefined;

    let telegramWatchStrategies = [...((previous?.telegramWatchStrategies ?? []) as TelegramWatchEntry[])];
    const legacy = previous?.telegramStrategyId;
    if (
      legacy
      && legacy !== (previous?.strategyId ?? tradeStrategyId)
      && !telegramWatchStrategies.some((row) => row.strategyId === legacy)
    ) {
      telegramWatchStrategies.push({
        strategyId: legacy,
        timeframe: previous?.telegramTimeframe ?? previous?.timeframe ?? 5,
        strategyParams: previous?.telegramStrategyParams ?? previous?.strategyParams,
      });
    }
    if (input.activateTelegramOnly && addWatchId && !telegramAlertsSupported(addWatchId)) {
      throw new BadRequestException('This strategy is not available for Telegram alerts.');
    }
    if (input.activateTelegramOnly && addWatchId && addWatchId !== tradeStrategyId) {
      const existing = telegramWatchStrategies.findIndex((row) => row.strategyId === addWatchId);
      const entry: TelegramWatchEntry = {
        strategyId: addWatchId,
        timeframe: input.timeframe
          ?? (isXauusdMrpcSwingStrategyId(addWatchId)
            ? mrpcSwingChartTimeframe(addWatchId)
            : defaultAutoTradeTimeframe(addWatchId))
          ?? previous?.timeframe
          ?? 5,
        strategyParams: { ...(addWatchParams ?? {}) },
        alertsEnabled: true,
      };
      if (existing >= 0) {
        telegramWatchStrategies[existing] = { ...telegramWatchStrategies[existing], ...entry, alertsEnabled: true };
      } else {
        telegramWatchStrategies.push(entry);
      }
    }
    if (input.removeTelegramStrategyId) {
      telegramWatchStrategies = telegramWatchStrategies.filter(
        (row) => row.strategyId !== input.removeTelegramStrategyId,
      );
    }
    if (
      input.telegramWatchStrategyId
      && typeof input.telegramWatchAlertsEnabled === 'boolean'
    ) {
      const idx = telegramWatchStrategies.findIndex((row) => row.strategyId === input.telegramWatchStrategyId);
      if (idx >= 0) {
        telegramWatchStrategies[idx] = {
          ...telegramWatchStrategies[idx],
          alertsEnabled: input.telegramWatchAlertsEnabled,
        };
      } else if (input.telegramWatchAlertsEnabled) {
        throw new BadRequestException('That strategy is not in your Telegram add-on list.');
      }
    }
    // Changing a running account to Ichimoku, Gold EMA or Gold Scalp: its own settings and timeframe, not those of the strategy before it.
    const switchedToCross = (tradeStrategyId === ICHIMOKU_ID || tradeStrategyId === GOLD_EMA_ID || usesSharedExit(tradeStrategyId)) && previous?.strategyId !== tradeStrategyId;
    const tradeParams = formIsTelegramDraft && previous && !switchedToCross
      ? (previous.strategyParams ?? params)
      : params;
    const tradeTimeframe = tradeStrategyId === GOLD_EMA_ID ? GOLD_EMA_TIMEFRAME : formIsTelegramDraft && previous && !switchedToCross
      ? (previous.timeframe ?? 5)
      : (input.timeframe ?? previous?.timeframe ?? 5);
    const movePercent = tradeParams.movePercent ?? previous?.movePercent ?? 0.05;
    const risk = resolveAutoTradeRisk({
      strategyParams: tradeParams,
      stopLossPoints: input.stopLossPoints,
      takeProfitPoints: input.takeProfitPoints,
      takeProfit2Points: input.takeProfit2Points,
      takeProfit3Points: input.takeProfit3Points,
      trailBufferPoints: input.trailBufferPoints,
    });
    let enableTargetTrailing =
      input.enableTargetTrailing !== undefined
        ? input.enableTargetTrailing
        : (previous?.enableTargetTrailing ?? true);
    let enablePyramidLayers = input.enablePyramidLayers ?? previous?.enablePyramidLayers ?? false;
    const pyramidMaxLayers = resolvePyramidMaxLayers(input.pyramidMaxLayers ?? previous?.pyramidMaxLayers);

    let enabled = input.enabled;
    let telegramAlertsEnabled =
      input.telegramAlertsEnabled
      ?? previous?.telegramAlertsEnabled
      ?? false;
    if (input.preserveRuntime && previous) {
      enabled = previous.enabled;
      if (input.telegramAlertsEnabled === undefined) {
        telegramAlertsEnabled = previous.telegramAlertsEnabled;
      }
    }
    if (input.activateTelegramOnly && previous) {
      enabled = previous.enabled;
      telegramAlertsEnabled = true;
    }
    if (!autoTradeTelegramAlerts()) telegramAlertsEnabled = false;
    if (!input.activateTelegramOnly && !input.preserveRuntime && enabled && telegramAlertsEnabled) {
      telegramWatchStrategies = telegramWatchStrategies.filter((row) => row.strategyId !== tradeStrategyId);
    }
    telegramWatchStrategies = telegramWatchStrategies.filter(
      (row) => row?.strategyId && telegramAlertsSupported(row.strategyId),
    );

    if (enabled && !previous?.enabled && !input.preserveRuntime && !input.activateTelegramOnly) {
      const active = await this.billing.countActiveStrategySlots(ownerId);
      await this.billing.assertCanEnableStrategy(ownerId, active);
    }
    const capitalGrowth = mergeCapitalGrowthDefaultsForSave({
      enableCapitalGrowthMode: input.enableCapitalGrowthMode,
      capitalGrowthMinProfitUsd: input.capitalGrowthMinProfitUsd,
      capitalGrowthMaxOpen: input.capitalGrowthMaxOpen,
      capitalGrowthBaseLot: input.capitalGrowthBaseLot,
      takeProfitMoney: input.takeProfitMoney ?? previous?.takeProfitMoney,
    }, previous);
    if (capitalGrowth.enableCapitalGrowthMode) {
      enableTargetTrailing = false;
      enablePyramidLayers = false;
    }
    const brokerForGrowth = capitalGrowth.enableCapitalGrowthMode
      ? await this.accounts.findOne({
        _id: new Types.ObjectId(input.accountId),
        ownerId: new Types.ObjectId(ownerId),
      }).lean().exec()
      : null;
    const growthVolume = capitalGrowth.enableCapitalGrowthMode
      ? resolveCapitalGrowthOrderLot(
        {
          ...capitalGrowth,
          capitalGrowthEquityLotTiers:
            input.capitalGrowthEquityLotTiers
            ?? previous?.capitalGrowthEquityLotTiers
            ?? false,
        },
        brokerForGrowth ?? undefined,
      )
      : input.volume;
    const defaultTgChat = this.telegram.defaultChatId();
    const telegramChatMerge = mergeTelegramChatIdForSave(
      // Without the owner's permission the group stays as it was; the rest of the form is saved.
      ((await this.rules?.telegram(ownerId)) ?? true) ? input.telegramChatId : undefined,
      previous?.telegramChatId,
      defaultTgChat,
    );
    const sessionUpdate: {
      $set: Record<string, unknown>;
      $setOnInsert: Record<string, unknown>;
      $unset?: Record<string, ''>;
    } = {
      $set: {
          enabled,
          symbol: input.symbol.trim(),
          volume: growthVolume,
          strategyId: tradeStrategyId,
          strategyParams: tradeParams,
          timeframe: tradeTimeframe,
          ...(tradeStrategyId === 'PDH_PDL_FVG_FIB' ? { pdLogicVersion: PD_SWEEP_FVG_LOGIC_VERSION } : {}),
          telegramStrategyId: tradeStrategyId,
          telegramWatchStrategies: telegramWatchStrategies,
          movePercent,
          stopLossPoints: risk.stopLossPoints,
          takeProfitPoints: risk.takeProfitPoints,
          takeProfit2Points: risk.takeProfit2Points,
          takeProfit3Points: risk.takeProfit3Points,
          trailBufferPoints: risk.trailBufferPoints,
          enableTargetTrailing,
          trailPeakLockPct:
            input.trailPeakLockPct
            ?? previous?.trailPeakLockPct
            ?? resolveScalpPeakLockPct(),
          ...defaultScalpTrailStepOnSave(tradeStrategyId, input, previous ?? undefined),
          enablePyramidLayers,
          pyramidMaxLayers,
          pyramidStepPoints: resolvePyramidStepPoints(
            input.pyramidStepPoints ?? previous?.pyramidStepPoints,
          ),
          takeProfitMoney: capitalGrowth.takeProfitMoney ?? input.takeProfitMoney ?? 0,
          enableCapitalGrowthMode: capitalGrowth.enableCapitalGrowthMode ?? false,
          capitalGrowthMinProfitUsd: capitalGrowth.capitalGrowthMinProfitUsd ?? 1,
          capitalGrowthMaxOpen: capitalGrowth.capitalGrowthMaxOpen ?? 5,
          capitalGrowthBaseLot: capitalGrowth.capitalGrowthBaseLot ?? 0.01,
          capitalGrowthEquityLotTiers:
            input.capitalGrowthEquityLotTiers
            ?? previous?.capitalGrowthEquityLotTiers
            ?? false,
          capitalGrowthContinuousEntry:
            input.capitalGrowthContinuousEntry
            ?? previous?.capitalGrowthContinuousEntry
            ?? true,
          capitalGrowthAutoFlip:
            input.capitalGrowthAutoFlip
            ?? previous?.capitalGrowthAutoFlip
            ?? true,
          exitMode: sharedExitMode(input.exitMode ?? previous?.exitMode),
          enableProfitProtect: capitalGrowth.enableCapitalGrowthMode
            ? false
            : input.enableProfitProtect ?? previous?.enableProfitProtect ?? false,
          profitProtectMinPoints: input.profitProtectMinPoints ?? previous?.profitProtectMinPoints ?? 0,
          profitProtectMinRiskPct: input.profitProtectMinRiskPct ?? previous?.profitProtectMinRiskPct ?? 50,
          profitProtectRetracePct: input.profitProtectRetracePct ?? previous?.profitProtectRetracePct ?? 50,
          profitProtectBookPct: input.profitProtectBookPct ?? previous?.profitProtectBookPct ?? 50,
          profitProtectFullCloseRetracePct:
            input.profitProtectFullCloseRetracePct
            ?? previous?.profitProtectFullCloseRetracePct
            ?? 0,
          profitProtectReEntryEnabled:
            input.profitProtectReEntryEnabled
            ?? previous?.profitProtectReEntryEnabled
            ?? false,
          profitProtectReEntrySlPoints:
            input.profitProtectReEntrySlPoints
            ?? previous?.profitProtectReEntrySlPoints
            ?? 10,
          profitProtectMaxCycles:
            input.profitProtectMaxCycles
            ?? previous?.profitProtectMaxCycles
            ?? 0,
          lossGuardEnabled: input.lossGuardEnabled ?? previous?.lossGuardEnabled ?? false,
          lossGuardBufferPips: input.lossGuardBufferPips ?? previous?.lossGuardBufferPips ?? 30,
          lossGuardBufferMode: input.lossGuardBufferMode ?? previous?.lossGuardBufferMode,
          lossGuardBufferUsd: input.lossGuardBufferUsd ?? previous?.lossGuardBufferUsd ?? 1,
          lossGuardReEntryDelaySec: input.lossGuardReEntryDelaySec ?? previous?.lossGuardReEntryDelaySec ?? 10,
          lossGuardAiReentry: input.lossGuardAiReentry ?? previous?.lossGuardAiReentry ?? false,
          lossGuardAiSlPoints: input.lossGuardAiSlPoints ?? previous?.lossGuardAiSlPoints ?? 5,
          lossGuardAiMinScore: input.lossGuardAiMinScore ?? previous?.lossGuardAiMinScore ?? 5,
          closeOnOppositeSignal:
            input.closeOnOppositeSignal
            ?? (enableTargetTrailing ? false : previous?.closeOnOppositeSignal ?? true),
          closeSlippage: input.closeSlippage ?? 30,
          telegramAlertsEnabled,
          lastError: undefined,
          ...(isGoldScalpStrategyId(tradeStrategyId) || isGoldScalpStrategyId(previous?.strategyId)
            ? { reentryWatch: undefined }
            : {}),
          ...(tradeStrategyId === 'SMC_GOLD_CHALLENGE'
            ? {
              challengeStartDateIst:
                input.challengeStartDateIst?.trim()
                || previous?.challengeStartDateIst
                || istCalendarDate(Math.floor(Date.now() / 1000)),
              challengeTier: input.challengeTier ?? previous?.challengeTier ?? '100_1000',
              stopLossPoints: CHALLENGE_SL_PRICE_POINTS,
            }
            : {}),
        },
      $setOnInsert: {
        ownerId: new Types.ObjectId(ownerId),
        accountId: new Types.ObjectId(input.accountId),
        tradesToday: 0,
        tradesDayKey: utcDayKey(),
        activityLog: [],
      },
    };
    if (telegramChatMerge.set !== undefined) {
      sessionUpdate.$set.telegramChatId = telegramChatMerge.set;
    }
    if (telegramChatMerge.unset) {
      sessionUpdate.$unset = { telegramChatId: '' };
    }
    for (const key of ['ichimoku', 'goldEma'] as const) {
      // Start from the next candle; an open trade is kept.
      if (enabled && !previous?.enabled && previous?.[key]) sessionUpdate.$unset = { ...sessionUpdate.$unset, [`${key}.seenBar`]: '' };
    }
    const openCross = previous?.ichimoku?.trade ?? previous?.goldEma?.trade;
    const session = await this.sessions.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId), accountId: new Types.ObjectId(input.accountId) },
      sessionUpdate,
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).exec();
    if (!session) throw new NotFoundException('Auto-trade session could not be saved.');
    if (input.activateTelegramOnly && addWatchId) {
      this.appendLog(
        session,
        'INFO',
        `Telegram add-on ON · ${addWatchId}${mt5Running ? ` · MT5 + TG still on ${tradeStrategyId}` : ''}`,
      );
      await this.saveSession(session);
    } else if (previous && previous.strategyId !== tradeStrategyId) {
      this.appendLog(
        session,
        'INFO',
        `Strategy updated · ${previous.strategyId} → ${tradeStrategyId}`,
      );
    }
    if (!input.activateTelegramOnly && (!previous || previous.enabled !== enabled)) {
      this.appendLog(
        session,
        enabled ? 'START' : 'STOP',
        enabled && tradeStrategyId === ICHIMOKU_ID
          ? `Started · Ichimoku Cloud · ${input.symbol.trim()} · ${input.volume} lots · SL at the candle before, exit when the cloud crosses back`
          : enabled && tradeStrategyId === GOLD_EMA_ID
          ? `Started · Gold 40/75 EMA · ${input.symbol.trim()} · ${input.volume} lots · M15 · emergency SL ${goldEmaStopPoints(tradeParams)} points, exit when the EMAs cross back`
          : enabled && usesSharedExit(tradeStrategyId)
          ? `Started · ${tradeStrategyId} · ${input.symbol.trim()} · ${input.volume} lots · SL at most ${risk.stopLossPoints} points · exit ${sharedExitMode(input.exitMode ?? previous?.exitMode)} · takes the trades of the backtest`
          : enabled
          ? `Started · ${tradeStrategyId} · ${input.symbol.trim()} · ${input.volume} lots · SL ${risk.stopLossPoints} / TP1 ${risk.takeProfitPoints} / TP2 ${risk.takeProfit2Points} pts${enableTargetTrailing ? ' · trailing ON' : ''}${enablePyramidLayers ? ' · pyramid layers ON' : ''}`
          : openCross
            ? `Stopped from the app. No new trade; ticket ${openCross.ticket ?? '(being looked up)'} is still closed by its own rules.`
            : 'Stopped from the app.',
      );
    }
    if (
      input.activateTelegramOnly
      || (previous && previous.strategyId !== tradeStrategyId)
      || !previous
      || previous.enabled !== enabled
    ) {
      await this.saveSession(session);
    }
    if (tradeStrategyId === 'RANGE_TRADING') {
      void this.rangeTrading
        .syncConfigFromAutoTrade(ownerId, enabled, input.symbol)
        .catch((error) => this.logger.warn(`Range config sync failed: ${error instanceof Error ? error.message : error}`));
    }
    if (tradeStrategyId === 'ZONE_BASKET') {
      void this.zoneBasket
        .syncConfigFromAutoTrade(ownerId, enabled, input.symbol)
        .catch((error) => this.logger.warn(`Zone basket config sync failed: ${error instanceof Error ? error.message : error}`));
    }
    if (tradeStrategyId === 'CANDLE_PATTERN_CONFIRM') {
      void this.candlePattern
        .syncConfigFromAutoTrade(ownerId, enabled, input.symbol)
        .catch((error) => this.logger.warn(`Candle pattern config sync failed: ${error instanceof Error ? error.message : error}`));
    }
    if (!input.preserveRuntime) {
      if (!enabled && !telegramAlertsEnabled) {
        await this.brokerSync.clearResumeIntent(ownerId, input.accountId);
      } else if (enabled || telegramAlertsEnabled) {
        await this.brokerSync.stopOtherSessionsForOwner(ownerId, input.accountId);
        await this.sessions.updateOne(
          {
            ownerId: new Types.ObjectId(ownerId),
            accountId: new Types.ObjectId(input.accountId),
          },
          {
            $set: { pausedByBrokerDisconnect: false },
            $unset: { resumeEnabled: '', resumeTelegramAlertsEnabled: '' },
          },
        ).exec();
      }
    }
    const publicSession = await this.toPublicSessionWithLive(session);
    if (enabled || (session.telegramAlertsEnabled && this.telegram.isConfigured())) {
      void this.runSession(session.id);
    }
    return publicSession;
  }

  /** Clears Gold Scalp paper-reentry leftovers that caused repeat "symbol specification" errors. */
  /**
   * PDH_PDL_FVG_FIB now runs the "PDH/PDL Liquidity Sweep + FVG" logic with broker limit orders. Sessions
   * saved with the old logic are disabled once (and reset to the new defaults) so the owner reviews the
   * backtest before trading it. Saving the session again marks it with the current version.
   */
  async migratePdSweepFvgSessions() {
    const rows = await this.sessions.find({
      strategyId: 'PDH_PDL_FVG_FIB',
      pdLogicVersion: { $ne: PD_SWEEP_FVG_LOGIC_VERSION },
    }).exec();
    for (const session of rows) {
      if (session.pdLogicVersion === 2 || session.pdLogicVersion === 3) {
        // v3/v4 (break-even, min FVG 1 pt, Fib TP1–TP3): same strategy, so the session keeps running with the new defaults.
        const params = { ...(session.strategyParams ?? {}) } as Record<string, number>;
        if (!params.minFvgPoints) params.minFvgPoints = 1;
        if (params.takeProfitR === 3) params.takeProfitR = 0;
        session.strategyParams = mergeStrategyParams('PDH_PDL_FVG_FIB', params);
        session.markModified('strategyParams');
        session.pdLogicVersion = PD_SWEEP_FVG_LOGIC_VERSION;
        this.appendLog(session, 'INFO', 'Strategy updated: TP1–TP4 = Fib retracement 0.786/0.618/0.5/0.382 (0 = PDH/PDL, 1 = entry), exit TP2, SL to entry at +1R, min FVG 1 pt.');
        await this.saveSession(session);
        continue;
      }
      const wasEnabled = session.enabled;
      session.enabled = false;
      session.pdLogicVersion = PD_SWEEP_FVG_LOGIC_VERSION;
      session.strategyParams = mergeStrategyParams('PDH_PDL_FVG_FIB', {});
      session.timeframe = 15;
      this.appendLog(
        session,
        wasEnabled ? 'STOP' : 'INFO',
        'Strategy changed to "PDH/PDL Liquidity Sweep + FVG" (limit orders, SL max 10 pts). Run a backtest, then enable it again.',
      );
      await this.saveSession(session);
    }
    if (rows.length) this.logger.log(`pd_sweep_fvg_migration sessions=${rows.length} upgraded to v${PD_SWEEP_FVG_LOGIC_VERSION}`);
  }

  async repairStaleSessions() {
    const result = await this.sessions.updateMany(
      {
        $or: [
          { strategyId: 'GOLD_SCALP', reentryWatch: { $exists: true, $ne: null } },
          {
            lastError: {
              $regex: 'Broker symbol specification is unavailable|No broker order was sent',
            },
          },
        ],
      },
      { $unset: { reentryWatch: '' }, $set: { lastError: undefined } },
    ).exec();
    if (result.modifiedCount > 0) {
      this.logger.log(`auto_trade_repair sessions=${result.modifiedCount} cleared reentryWatch/lastError`);
    }
  }

  private async pauseAutoTradeForUnconnectedBrokers(ownerId?: string) {
    const active = await this.sessions
      .find({
        ...(ownerId ? { ownerId: new Types.ObjectId(ownerId) } : {}),
        $or: [{ enabled: true }, { telegramAlertsEnabled: true }],
      })
      .limit(80)
      .exec();
    for (const session of active) {
      const account = await this.accounts
        .findOne({ _id: session.accountId, ownerId: session.ownerId })
        .exec();
      if (!account) {
        session.enabled = false;
        session.telegramAlertsEnabled = false;
        session.lastError = 'Broker account was removed.';
        this.appendLog(session, 'STOP', session.lastError);
        await this.saveSession(session);
        continue;
      }
      const brokerReady = account.platform === 'MT5'
        && account.connectionStatus === 'CONNECTED'
        && Boolean(account.terminalId);
      if (!brokerReady) {
        await this.brokerSync.pauseForBrokerDisconnect(String(session.ownerId), String(session.accountId));
      }
    }
  }

  /** Capital-growth sessions: faster pass while slots are open or flat (robot refill). */
  async runCapitalGrowthSessions() {
    if (this.growthScanRunning) return;
    this.growthScanRunning = true;
    try {
      const growthSessions = await this.sessions
        .find({ enabled: true, enableCapitalGrowthMode: true, capitalGrowthContinuousEntry: { $ne: false } })
        .limit(25)
        .exec();
      for (const row of growthSessions) {
        await this.runSession(String(row.id));
      }
    } catch (error) {
      this.logger.warn(`Capital growth fast scan failed: ${error instanceof Error ? error.message : error}`);
    } finally {
      this.growthScanRunning = false;
    }
  }

  async runEnabledSessions() {
    if (this.running) return;
    this.running = true;
    try {
      await this.pauseAutoTradeForUnconnectedBrokers();
      const candidates = await this.sessions
        .find({
          $or: [
            { enabled: true },
            { telegramAlertsEnabled: true },
            { 'telegramWatchStrategies.0': { $exists: true } },
            { 'ichimoku.trade.comment': { $exists: true } },
            { 'goldEma.trade.comment': { $exists: true } },
          ],
        })
        .limit(80)
        .exec();
      const seen = new Set<string>();
      for (const session of candidates) {
        const id = String(session.id);
        if (seen.has(id)) continue;
        if (!session.enabled && !this.sessionHasTelegramLanes(session) && !session.ichimoku?.trade && !session.goldEma?.trade) continue;
        seen.add(id);
        await this.runSession(id);
      }
    } catch (error) {
      this.logger.warn('Auto-trade scheduler pass failed.');
      if (isMongoVersionConflict(error)) {
        this.logger.debug(`Scheduler pass: session doc updated elsewhere (${error instanceof Error ? error.message : 'version'})`);
      } else {
        this.logger.debug(error instanceof Error ? error.message : 'unknown error');
      }
    } finally {
      this.running = false;
    }
  }

  private async sessionsDeliveringToChat(chatId: string): Promise<AutoTradeDocument[]> {
    const resolved = this.telegram.resolveChatId(chatId.trim());
    if (!resolved) return [];
    const candidates = await this.sessions
      .find({
        $or: [
          { telegramAlertsEnabled: true },
          { 'telegramWatchStrategies.0': { $exists: true } },
        ],
      })
      .limit(80)
      .exec();
    return this.withTelegramOpen(candidates.filter(
      (row) =>
        this.sessionHasTelegramLanes(row)
        && this.telegram.resolveChatId(row.telegramChatId) === resolved,
    ));
  }

  private collectTelegramReportTrades(
    sessions: AutoTradeDocument[],
    targetDay: string,
  ): { trades: TelegramAlertRecord[]; strategies: Set<string>; symbol: string } {
    const trades: TelegramAlertRecord[] = [];
    const strategies = new Set<string>();
    let symbol = 'XAUUSD';
    for (const session of sessions) {
      const dayRows = this.recordsFromSession(session).filter((row) => row.dayKey === targetDay);
      trades.push(...dayRows);
      for (const row of dayRows) strategies.add(row.strategyId);
      strategies.add(session.strategyId ?? 'GOLD_SCALP');
      symbol = session.symbol;
    }
    return { trades, strategies, symbol };
  }

  /** On-demand daily backtest-style report for a Telegram chat (testing / manual). */
  async sendTelegramDailyReportToChat(
    chatId: string,
    dayKey?: string,
  ): Promise<{ ok: boolean; message: string }> {
    if (!this.telegram.hasBotToken()) {
      return { ok: false, message: 'TELEGRAM_BOT_TOKEN is not set on the API.' };
    }
    const resolved = this.telegram.resolveChatId(chatId.trim());
    if (!resolved) return { ok: false, message: 'Invalid chat id.' };
    const targetDay =
      dayKey?.trim()
      || istCalendarDate(Math.floor(Date.now() / 1000));
    const group = await this.sessionsDeliveringToChat(resolved);
    if (group.length === 0) {
      return { ok: false, message: 'No Telegram-enabled auto-trade session uses this chat.' };
    }

    const { trades, strategies, symbol } = this.collectTelegramReportTrades(group, targetDay);
    const summary = summarizeTelegramDay(trades, targetDay);
    const strategyLabel = [...strategies].map((id) => id.replaceAll('_', ' ')).join(' + ');
    const lots = telegramReportLots();
    const usdInr = Number(process.env.TELEGRAM_REPORT_USD_INR ?? 84) || 84;
    const svg = buildTelegramDailyReportSvg({
      dayKey: targetDay,
      symbol,
      strategyLabel,
      summary,
      trades,
      lots,
      usdInr,
    });
    const caption = dailyReportCaptionHtml(summary, symbol);
    const png = await svgToPngBuffer(svg);
    if (png) {
      const sent = await this.telegram.sendDailyReportPhoto(resolved, png, caption);
      if (!sent) return { ok: false, message: 'Telegram rejected the report image.' };
      return { ok: true, message: `Daily report sent · ${targetDay} (IST) · ${summary.signals} signal(s).` };
    }
    const text = `${dailyReportCaption(summary, symbol)}\n\n(Image export unavailable — text summary only.)`;
    const sent = await this.telegram.sendPlainMessage(resolved, text);
    return sent
      ? { ok: true, message: `Daily report (text) · ${targetDay} · ${summary.signals} signal(s).` }
      : { ok: false, message: 'Could not send report to Telegram.' };
  }

  async runDailyTelegramReports() {
    if (!this.telegram.isConfigured()) return;
    const { hour, minute } = istHourMinute();
    if (hour !== 0 || minute >= 20) return;
    const reportDay = previousIstCalendarDate();
    const rows = await this.sessions
      .find({
        $or: [
          { telegramAlertsEnabled: true },
          { 'telegramWatchStrategies.0': { $exists: true } },
        ],
        telegramDailyReportEnabled: { $ne: false },
      })
      .limit(50)
      .exec();
    const pending = await this.withTelegramOpen(rows.filter(
      (row) => this.sessionHasTelegramLanes(row) && row.lastTelegramDailyReportDay !== reportDay,
    ));
    if (pending.length === 0) return;

    const byChat = new Map<string, AutoTradeDocument[]>();
    for (const session of pending) {
      const chatId = this.telegram.resolveChatId(session.telegramChatId);
      if (!chatId) continue;
      const list = byChat.get(chatId) ?? [];
      list.push(session);
      byChat.set(chatId, list);
    }

    for (const [chatId, group] of byChat) {
      const { trades, strategies, symbol } = this.collectTelegramReportTrades(group, reportDay);
      const summary = summarizeTelegramDay(trades, reportDay);
      const strategyLabel = [...strategies].map((id) => id.replaceAll('_', ' ')).join(' + ');
      const lots = telegramReportLots();
      const usdInr = Number(process.env.TELEGRAM_REPORT_USD_INR ?? 84) || 84;
      const svg = buildTelegramDailyReportSvg({
        dayKey: reportDay,
        symbol,
        strategyLabel,
        summary,
        trades,
        lots,
        usdInr,
      });
      const caption = dailyReportCaptionHtml(summary, symbol);
      const png = await svgToPngBuffer(svg);
      if (png) {
        await this.telegram.sendDailyReportPhoto(chatId, png, caption);
      } else {
        await this.telegram.sendPlainMessage(
          chatId,
          `${dailyReportCaption(summary, symbol)}\n\n(Image export unavailable — summary only.)`,
        );
      }
      for (const session of group) {
        session.lastTelegramDailyReportDay = reportDay;
        this.appendLog(session, 'INFO', `Telegram daily report · ${reportDay} (IST).`);
        await this.saveSession(session);
      }
    }
  }

  private normalizedWatches(session: AutoTradeDocument): TelegramWatchEntry[] {
    const tradeId = session.strategyId ;
    const rows = [...(session.telegramWatchStrategies ?? [])] as TelegramWatchEntry[];
    const legacy = session.telegramStrategyId;
    if (
      legacy
      && legacy !== tradeId
      && !rows.some((row) => row.strategyId === legacy)
    ) {
      rows.push({
        strategyId: legacy,
        timeframe: session.telegramTimeframe ?? session.timeframe ?? 5,
        strategyParams: session.telegramStrategyParams ?? session.strategyParams,
      });
    }
    return rows.filter(
      (row) => row?.strategyId
        && row.strategyId !== tradeId
        && telegramAlertsSupported(row.strategyId),
    );
  }

  private watchAlertsOn(row: TelegramWatchEntry): boolean {
    return row.alertsEnabled !== false;
  }

  private activeTelegramWatches(session: AutoTradeDocument): TelegramWatchEntry[] {
    return this.normalizedWatches(session).filter((row) => this.watchAlertsOn(row));
  }

  /** Only the sessions of accounts the platform owner lets send to Telegram. */
  private async withTelegramOpen(rows: AutoTradeDocument[]): Promise<AutoTradeDocument[]> {
    if (!this.rules) return rows;
    const open: AutoTradeDocument[] = [];
    for (const row of rows) if (await this.rules.telegram(String(row.ownerId))) open.push(row);
    return open;
  }

  private sessionHasTelegramLanes(session: AutoTradeDocument): boolean {
    // Signal alerts moved to Forex Strategies: auto trade only trades now (and sends no daily report).
    if (!autoTradeTelegramAlerts() || !this.telegram.isConfigured()) return false;
    const tradeId = session.strategyId ?? 'AI_MOMENTUM';
  if (session.telegramAlertsEnabled && this.telegram.supportsStrategy(tradeId)) return true;
    return this.activeTelegramWatches(session).some((row) => this.telegram.supportsStrategy(row.strategyId));
  }

  private async buildLiveEvaluationForStrategy(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    tick: { bid: number; ask: number },
    config: {
      strategyId: StrategyId;
      timeframe: number;
      params: StrategyParams | Record<string, number>;
      referenceAsk?: number;
    },
  ): Promise<LiveSignalEvaluation> {
    const { strategyId, timeframe } = config;
    const params = mergeLiveStrategyParams(strategyId, session, config.params);
    const { evaluation, bars, emaBars } = await evaluateStrategyLive({
      strategyId,
      symbol: session.symbol,
      timeframe,
      params,
      tick,
      referenceAsk: config.referenceAsk,
      capitalGrowth: strategyId === session.strategyId && capitalGrowthActive(session),
      load: (barTf, maxBars) => this.connections.priceHistory(account.platform, account.terminalId!, {
        symbol: session.symbol,
        timeframe: barTf,
        maxBars,
      }),
      newsStatus: () => this.resolveXauusdScalpNewsStatus(String(session.ownerId), session),
    });
    if (strategyId === 'RANGE_TRADING' && bars?.length) {
      void this.rangeTrading
        .persistBarProcessing(String(session.ownerId), session.symbol, bars)
        .catch((error) => this.logger.warn(`Range persist failed: ${error instanceof Error ? error.message : error}`));
    }
    if (strategyId === 'ZONE_BASKET' && bars?.length) {
      void this.zoneBasket
        .persistBarProcessing(String(session.ownerId), session.symbol, bars)
        .catch((error) => this.logger.warn(`Zone basket persist failed: ${error instanceof Error ? error.message : error}`));
    }
    if (strategyId === 'CANDLE_PATTERN_CONFIRM' && bars?.length) {
      void this.candlePattern
        .persistBarProcessing(String(session.ownerId), session.symbol, bars, emaBars?.m15)
        .catch((error) => this.logger.warn(`Candle pattern persist failed: ${error instanceof Error ? error.message : error}`));
    }
    return evaluation;
  }

  private async buildLiveEvaluation(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    tick: { bid: number; ask: number },
  ): Promise<LiveSignalEvaluation> {
    const strategyId = session.strategyId ?? 'AI_MOMENTUM';
    return this.buildLiveEvaluationForStrategy(session, account, tick, {
      strategyId,
      timeframe: session.timeframe ?? 5,
      params: mergeLiveStrategyParams(strategyId, session, session.strategyParams ?? { movePercent: session.movePercent }),
      referenceAsk: session.referenceAsk,
    });
  }

  private async processTelegramWatchLane(
    session: AutoTradeDocument,
    evaluation: LiveSignalEvaluation,
    alertStrategyId: StrategyId,
    state: { lastSignal?: AutoTradeSignal; lastSignalAt?: Date },
    watchParams?: StrategyParams,
  ): Promise<{ lastSignal?: AutoTradeSignal; lastSignalAt?: Date }> {
    const previous = state.lastSignal;
    const signal = evaluation.signal;
    const next = { ...state };
    if (signal !== previous || !state.lastSignalAt) {
      next.lastSignal = signal;
      next.lastSignalAt = new Date();
    }
    const signalEdge = (signal === 'BUY' || signal === 'SELL') && signal !== previous;
    const primaryStrategy = session.strategyId ?? 'AI_MOMENTUM';
    const isAddonLane = alertStrategyId !== primaryStrategy;
    const deferToMt5Fill =
      session.enabled
      && session.telegramAlertsEnabled
      && alertStrategyId === primaryStrategy
      && (signal === 'BUY' || signal === 'SELL');
    const maySendTelegram =
      Boolean(evaluation.alertKey?.trim())
      || (!isAddonLane && signalEdge);
    if (maySendTelegram && !deferToMt5Fill) {
      await this.syncTelegramAlerts(session, evaluation, alertStrategyId, watchParams);
    }
    return next;
  }

  private async withSessionRunLock<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const prior = this.sessionRunTail.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prior.finally(() => gate);
    this.sessionRunTail.set(sessionId, tail);
    await prior;
    try {
      return await run();
    } finally {
      release();
      if (this.sessionRunTail.get(sessionId) === tail) {
        this.sessionRunTail.delete(sessionId);
      }
    }
  }

  /** PDH/PDL Sweep + FVG: broker LIMIT orders (or paper simulation); filled trades close by broker SL/TP. */
  private async runPdSweepFvgSession(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    tick: { bid: number; ask: number },
    allowEntries: boolean,
  ): Promise<void> {
    const params = mergeLiveStrategyParams(session.strategyId ?? 'PDH_PDL_FVG_FIB', session, session.strategyParams ?? {}) as Record<string, number>;
    const result = await runPdLimitCycle(
      { brokerAccounts: this.brokerAccounts, connections: this.connections },
      {
        ownerId: String(session.ownerId),
        accountId: String(session.accountId),
        symbol: session.symbol,
        volume: session.volume,
        params,
        records: (session.pdLimitOrders ?? []) as never,
        account,
        tick,
        allowEntries,
        persist: async (records) => {
          session.pdLimitOrders = records;
          session.markModified('pdLimitOrders');
          await this.saveSession(session);
        },
        log: (kind, message) => {
          if (session.activityLog?.[0]?.message === message.slice(0, 280)) return;
          this.appendLog(session, kind, message);
        },
      },
    );
    session.pdLimitOrders = result.records;
    session.markModified('pdLimitOrders');
    const active = result.records.filter((row) => row.status === 'PENDING');
    session.lastSignal = active.length ? active[active.length - 1].side : 'HOLD';
    session.lastSignalAt = new Date();
    if (result.records.some((row) => row.status === 'PENDING' && row.mode === 'LIVE')) {
      session.lastEntryAt = new Date();
    }
    session.lastError = undefined;
    this.appendLogOnce(session, result.note);
  }

  /** Ichimoku Cloud and Gold 40/75 EMA: own entries, SL at the broker, and exit when the lines cross back. */
  private async runCrossSession(
    key: 'ichimoku' | 'goldEma',
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    tick: { bid: number; ask: number },
    allowEntries: boolean,
  ): Promise<void> {
    const keep = (state: IchimokuState) => {
      const before = session[key]?.trade?.ticket;
      const ticket = state.trade?.ticket;
      session[key] = state;
      session.markModified(key);
      // Another strategy running now must not manage this position as its own.
      session.managedTickets = [
        ...(session.managedTickets ?? []).filter((row) => row !== before && row !== ticket),
        ...(allowEntries && ticket ? [ticket] : []),
      ];
    };
    const engine = key === 'goldEma' ? GOLD_EMA_ENGINE : ICHIMOKU_ENGINE;
    const opened = session[key]?.entriesToday;
    const { state, note } = await runIchimokuCycle(
      { brokerAccounts: this.brokerAccounts, connections: this.connections, journal: this.journal },
      {
        ownerId: String(session.ownerId),
        accountId: String(session.accountId),
        account,
        symbol: session.symbol,
        timeframe: key === 'goldEma' ? GOLD_EMA_TIMEFRAME : session.timeframe ?? 15,
        volume: session.volume,
        slippage: session.closeSlippage ?? 30,
        engine,
        params: mergeStrategyParams(engine.strategyId, session.strategyId === engine.strategyId ? session.strategyParams : {}),
        state: session[key] ?? {},
        allowEntries,
        tick: async (symbol) => (symbol === session.symbol ? tick
          : this.connections.symbolInfoTick(account.platform, account.terminalId!, symbol)),
        persist: async (next) => {
          // A copy: the runner goes on changing its own.
          keep(structuredClone(next));
          await this.saveSession(session);
        },
        log: (kind, message) => {
          if (session.activityLog?.[0]?.message === message.slice(0, 280)) return;
          this.appendLog(session, kind, message);
          if (kind === 'OPEN' || kind === 'CLOSE') {
            session.lastTradeAt = new Date();
            session.tradesToday += 1;
          }
        },
      },
    );
    keep(state);
    if (!allowEntries) return;
    if (state.trade?.ticket) session.lastOrderTicket = state.trade.ticket;
    if (state.entriesToday && state.entriesToday !== opened) session.lastEntryAt = new Date();
    session.lastSignal = state.trade?.side ?? 'HOLD';
    session.lastSignalAt = new Date();
    if (note) this.appendLogOnce(session, note);
  }

  private noteStrategyOff(session: AutoTradeDocument) {
    session.lastError = STRATEGY_OFF;
    session.reentryWatch = undefined;
    this.appendLogOnce(session, `${STRATEGY_OFF} No new trades; open trades are managed to their end.`);
  }

  private appendLogOnce(session: AutoTradeDocument, message: string) {
    if (session.activityLog?.[0]?.message === message.slice(0, 280)) return;
    this.appendLog(session, 'INFO', message);
  }

  private async saveSession(session: AutoTradeDocument): Promise<void> {
    try {
      await session.save();
    } catch (error) {
      if (!isMongoVersionConflict(error)) throw error;
      this.logger.debug(
        `Session ${session.id} save conflict — reloading once (${error instanceof Error ? error.message : 'version'})`,
      );
      const fresh = await this.sessions.findById(session._id).exec();
      if (!fresh) return;
      const dirty = session.toObject({ depopulate: true }) as unknown as Record<string, unknown>;
      delete dirty._id;
      delete dirty.__v;
      delete dirty.createdAt;
      delete dirty.updatedAt;
      await this.sessions.updateOne({ _id: session._id }, { $set: dirty }).exec();
      session.isNew = false;
    }
  }

  async runSession(sessionId: string) {
    return this.withSessionRunLock(sessionId, () => this.runSessionCore(sessionId));
  }

  private async runSessionCore(sessionId: string) {
    const session = await this.sessions.findById(sessionId).exec();
    if (!session) return;
    const tradeStrategyId = session.strategyId ?? 'AI_MOMENTUM';
    const open = await this.rules?.of(String(session.ownerId));
    /** False: the platform owner switched the strategy off. Open trades are managed to their end, nothing new is opened. */
    const strategyOn = open?.allows('FOREX', tradeStrategyId) ?? true;
    const telegramActive = this.sessionHasTelegramLanes(session) && (open?.telegram ?? true);
    const storedWatches = this.normalizedWatches(session);
    if (!session.enabled && !telegramActive && !session.ichimoku?.trade && !session.goldEma?.trade) return;

    session.lastRunAt = new Date();
    session.lastError = undefined;
    const dayKey = utcDayKey();
    if (session.tradesDayKey !== dayKey) {
      session.tradesDayKey = dayKey;
      session.tradesToday = 0;
    }
    const challengeIstDay = istCalendarDayKey();
    if (usesGold1000Challenge(session.strategyId) && session.challengeDayKey !== challengeIstDay) {
      session.challengeDayKey = challengeIstDay;
      session.challengeOpensToday = 0;
    }
    if (
      isGoldScalpStrategyId(session.strategyId)
      && session.reentryWatch
      && session.reentryWatch.source !== 'profit_protect'
      && session.reentryWatch.source !== 'loss_guard'
    ) {
      session.reentryWatch = undefined;
    }
    try {
      if (session.enabled && !isStrategyId(tradeStrategyId)) {
        throw new Error(`Strategy ${tradeStrategyId} is no longer available. Auto-trade cannot manage positions; select another strategy and check open positions.`);
      }
      const account = await this.accounts.findOne({
        _id: session.accountId,
        ownerId: session.ownerId,
      }).exec();
      if (!account) {
        session.lastError = 'Broker account was removed.';
        session.enabled = false;
        this.appendLog(session, 'ERROR', session.lastError);
        await this.saveSession(session);
        return;
      }
      if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
        const note = 'Broker not connected — engine waiting for MT5 (check bridge + account CONNECTED).';
        if (session.lastError !== note) {
          session.lastError = note;
          this.appendLog(session, 'INFO', note);
          await this.saveSession(session);
        }
        await this.brokerSync.pauseForBrokerDisconnect(String(session.ownerId), String(session.accountId));
        return;
      }

      if (applyCapitalGrowthRuntime(session, account)) {
        await this.saveSession(session);
      }

      let tick = await this.resolveSessionTick(session, account);
      session.lastBid = tick.bid;
      session.lastAsk = tick.ask;

      if (session.enabled && isPdFvgStrategyId(tradeStrategyId)) {
        await this.runPdSweepFvgSession(session, account, tick, strategyOn);
        if (!strategyOn) this.noteStrategyOff(session);
        await this.saveSession(session);
        return;
      }

      const crossOn = session.enabled && (tradeStrategyId === ICHIMOKU_ID || tradeStrategyId === GOLD_EMA_ID);
      if (crossOn || session.ichimoku?.trade || session.goldEma?.trade) {
        for (const [key, id] of [['ichimoku', ICHIMOKU_ID], ['goldEma', GOLD_EMA_ID]] as const) {
          const on = crossOn && strategyOn && tradeStrategyId === id;
          // An open trade is followed to its end also after a stop or a change of strategy.
          if (on || session[key]?.trade) await this.runCrossSession(key, session, account, tick, on);
        }
        if (crossOn && !strategyOn) this.noteStrategyOff(session);
        if (crossOn || (!session.enabled && !telegramActive)) {
          await this.saveSession(session);
          return;
        }
      }

      let evaluation: LiveSignalEvaluation | undefined;

      if (session.enabled) {
        evaluation = await this.buildLiveEvaluation(session, account, tick);
        if (tradeStrategyId === 'AI_MOMENTUM' && session.referenceAsk === undefined && capitalGrowthActive(session)) {
          session.referenceAsk = evaluation.referenceAsk ?? tick.ask;
          session.lastSignal = 'HOLD';
          session.lastSignalAt = new Date();
          await this.saveSession(session);
          return;
        }
        const signal = evaluation.signal;
        const previousSignal = session.lastSignal;
        session.lastSignal = signal;
        if (signal !== previousSignal || !session.lastSignalAt) {
          session.lastSignalAt = new Date();
        }
      }

      if (telegramActive && isFxSpotSessionOpen()) {
        // Signal alerts (same scan as backtest) — Telegram-only *or* MT5 + Telegram on the trade strategy.
        if (
          session.telegramAlertsEnabled
          && this.telegram.supportsStrategy(tradeStrategyId)
        ) {
          if (!session.enabled) {
            const primaryEval = await this.buildLiveEvaluationForStrategy(session, account, tick, {
              strategyId: tradeStrategyId,
              timeframe: session.timeframe ?? 5,
              params: mergeLiveStrategyParams(tradeStrategyId, session, session.strategyParams ?? { movePercent: session.movePercent }),
            });
            const primaryState = await this.processTelegramWatchLane(session, primaryEval, tradeStrategyId, {
              lastSignal: session.telegramLastSignal,
              lastSignalAt: session.telegramLastSignalAt,
            });
            session.telegramLastSignal = primaryState.lastSignal;
            session.telegramLastSignalAt = primaryState.lastSignalAt;
          } else if (evaluation) {
            const primaryState = await this.processTelegramWatchLane(session, evaluation, tradeStrategyId, {
              lastSignal: session.telegramLastSignal,
              lastSignalAt: session.telegramLastSignalAt,
            });
            session.telegramLastSignal = primaryState.lastSignal;
            session.telegramLastSignalAt = primaryState.lastSignalAt;
          }
        }
        // Add-on watches — at most two heavy evaluations per ~45s cycle (spreads MetaRPC load).
        const addonActive = storedWatches.filter((row) => this.watchAlertsOn(row));
        const addonBudget = Math.min(2, addonActive.length);
        const addonStart = addonActive.length
          ? Math.floor(Date.now() / 45_000) % addonActive.length
          : 0;
        const addonEval = new Set<TelegramWatchEntry>();
        for (let offset = 0; offset < addonBudget; offset += 1) {
          addonEval.add(addonActive[(addonStart + offset) % addonActive.length]);
        }
        const nextWatches: TelegramWatchEntry[] = [];
        for (const watch of storedWatches) {
          if (!this.watchAlertsOn(watch)) {
            nextWatches.push(watch);
            continue;
          }
          if (!addonEval.has(watch)) {
            nextWatches.push(watch);
            continue;
          }
          const watchTf = watch.timeframe ?? defaultAutoTradeTimeframe(watch.strategyId) ?? 5;
          const watchParams = mergeLiveStrategyParams(
            watch.strategyId,
            session,
            watch.strategyParams ?? {},
          );
          let watchEval: LiveSignalEvaluation;
          let barScanTime = watch.lastTelegramBarScanTime;
          if (isXauusdMrpcSwingStrategyId(watch.strategyId)) {
            const xauusdMrpcScalpBars = await loadXauusdMrpcScalpBarSet((barTf, maxBars) => this.connections.priceHistory(
              account.platform,
              account.terminalId!,
              { symbol: session.symbol, timeframe: barTf, maxBars },
            ));
            const newsStatus = await this.resolveXauusdScalpNewsStatus(String(session.ownerId), session);
            const swingResult = evaluateMrpcSwingTelegramWatch({
              strategyId: watch.strategyId,
              symbol: session.symbol,
              params: watchParams,
              bars: xauusdMrpcScalpBars,
              bid: tick.bid,
              ask: tick.ask,
              newsStatus,
              lastTelegramBarScanTime: watch.lastTelegramBarScanTime,
            });
            watchEval = swingResult;
            barScanTime = swingResult.barScanTime ?? barScanTime;
          } else {
            watchEval = await this.buildLiveEvaluationForStrategy(session, account, tick, {
              strategyId: watch.strategyId,
              timeframe: watchTf,
              params: watchParams,
            });
          }
          const nextState = await this.processTelegramWatchLane(
            session,
            watchEval,
            watch.strategyId,
            {
              lastSignal: watch.lastSignal,
              lastSignalAt: watch.lastSignalAt,
            },
            watchParams,
          );
          nextWatches.push({
            ...watch,
            timeframe: watchTf,
            strategyParams: { ...watchParams },
            lastSignal: nextState.lastSignal,
            lastSignalAt: nextState.lastSignalAt,
            lastTelegramBarScanTime: barScanTime,
          });
        }
        if (storedWatches.length > 0 || nextWatches.length > 0) {
          session.telegramWatchStrategies = nextWatches;
        }
        await this.pollTelegramTargetReplies(session, tick.bid, tick.ask);
      }

      if (!session.enabled) {
        if (telegramActive) {
          const note = 'MT5 auto-trade is off (Telegram-only run mode). Alerts only — set Run mode to MT5 + Telegram to place orders.';
          if (session.lastError !== note) {
            session.lastError = note.slice(0, 240);
            this.appendLog(session, 'INFO', note);
          }
        }
        await this.saveSession(session);
        return;
      }

      if (!evaluation) {
        await this.saveSession(session);
        return;
      }

      let signal = evaluation.signal;

      const allPositions = await this.connections.listPositions(account.platform, account.terminalId);
      this.syncManagedTickets(session, allPositions);

      const symbolPositions = allPositions.filter(
        (row) => row.symbol.toUpperCase() === session.symbol.toUpperCase(),
      );
      const manualAdopt = adoptManualSessionTickets(session.managedTickets ?? [], symbolPositions);
      if (manualAdopt.adopted.length > 0) {
        session.managedTickets = manualAdopt.tickets;
        const listed = manualAdopt.adopted.slice(0, 4).join(', ');
        const more = manualAdopt.adopted.length > 4 ? ` +${manualAdopt.adopted.length - 4} more` : '';
        this.appendLog(
          session,
          'INFO',
          `Manual entry adopted for trail (existing legs kept) · ticket(s) ${listed}${more}.`,
        );
      }
      const managedPositions = symbolPositions.filter((row) => this.isManagedBySession(session, row));
      const botOpenPositions = managedPositions.filter((row) => isBotOpenedAutoTradePosition(row));

      if (strategyOn && await this.tryCapitalGrowthLiveM5Flip(session, account, tick, botOpenPositions)) {
        await this.saveSession(session);
        return;
      }

      if (
        strategyOn
        && capitalGrowthContinuousEntryEnabled(session)
        && session.strategyId === 'XAUUSD_MRPC_SCALP'
        && botOpenPositions.length < capitalGrowthMaxOpen(session)
      ) {
        const robot = await this.tryMrpcGrowthRobotEvaluation(session, account, tick, botOpenPositions);
        const robotCanAdd = robot
          && (robot.signal === 'BUY' || robot.signal === 'SELL')
          && capitalGrowthCanAddEntry(session, robot.signal, botOpenPositions);
        if (robotCanAdd && signal === 'HOLD') {
          evaluation = robot;
          signal = robot.signal;
          session.lastSignal = signal;
          session.lastSignalAt = new Date();
          const label = botOpenPositions.length === 0 ? 'new slot' : 'refilling slot';
          this.appendLog(
            session,
            'INFO',
            `Growth robot: ${label} (${botOpenPositions.length}/${session.capitalGrowthMaxOpen ?? 5}) · ${robot.note?.slice(0, 100) ?? signal}`,
          );
        } else if (signal === 'HOLD') {
          const robotWhy = await this.describeMrpcRobotRejection(session, account, tick, botOpenPositions);
          const note = `No entry: ${evaluation.note ?? 'scan HOLD'} · robot: ${robotWhy}`.slice(0, 240);
          if (session.lastError !== note) {
            session.lastError = note;
            this.appendLog(session, 'INFO', note);
          }
        }
      }

      const liveParams = mergeLiveStrategyParams(
        tradeStrategyId,
        session,
        session.strategyParams ?? { movePercent: session.movePercent },
      );
      const risk = resolveAutoTradeRisk({
        strategyParams: liveParams,
        stopLossPoints: session.stopLossPoints,
        takeProfitPoints: session.takeProfitPoints,
        takeProfit2Points: session.takeProfit2Points,
        takeProfit3Points: session.takeProfit3Points,
        trailBufferPoints: session.trailBufferPoints,
      });
      const openTicketList = managedPositions.map((row) => row.ticket);
      await this.settleClosedPlans(session, openTicketList, tick.bid, tick.ask, account);
      if (session.strategyId === 'RANGE_TRADING') {
        void this.rangeTrading
          .reconcileOpenTrades(
            String(session.ownerId),
            String(session.accountId),
            session.symbol,
            { bid: tick.bid, ask: tick.ask },
          )
          .catch((error) => this.logger.warn(`Range reconcile: ${error instanceof Error ? error.message : error}`));
      }
      if (isBasketMultiEntryStrategy(session.strategyId)) {
        const basketSvc = session.strategyId === 'CANDLE_PATTERN_CONFIRM' ? this.candlePattern : this.zoneBasket;
        void basketSvc
          .reconcileOpenTrades(
            String(session.ownerId),
            String(session.accountId),
            session.symbol,
            { bid: tick.bid, ask: tick.ask },
          )
          .catch((error) => this.logger.warn(`Basket reconcile: ${error instanceof Error ? error.message : error}`));
        const basketClosed = await this.tryCloseZoneBasket(session, account, botOpenPositions, tick.bid, tick.ask);
        if (basketClosed) {
          await this.saveSession(session);
          return;
        }
      }
      const prevPlans = (session.managedTradePlans ?? []) as ManagedTradePlan[];
      const settledTickets = prevPlans
        .filter((plan) => !openTicketList.includes(plan.ticket))
        .map((plan) => plan.ticket);
      this.markTelegramThreadsClosedForTickets(session, settledTickets);
      session.managedTradePlans = syncManagedTradePlans(
        (session.managedTradePlans ?? []) as ManagedTradePlan[],
        managedPositions.map((row) => row.ticket),
      );
      if (managedPositions.length === 0) {
        const staleThreads = this.threadsFromSession(session).filter((row) => row.ticket !== undefined && !row.closed);
        if (staleThreads.length > 0) {
          this.markTelegramThreadsClosedForTickets(session, staleThreads.map((row) => row.ticket!));
          const keys = [...new Set(staleThreads.map((row) => row.key))].slice(0, 3).join(', ');
          this.appendLog(session, 'INFO', `No open bot positions — cleared stale setup lock (${keys}).`);
        }
      }

      const sharedPlans = new Map(
        ((session.managedTradePlans ?? []) as ManagedTradePlan[]).filter((plan) => plan.exitMode).map((plan) => [plan.ticket, plan] as const),
      );
      // Trades under the shared rules end by them, also after a change of strategy.
      const ownRulePositions = managedPositions.filter((row) => !sharedPlans.has(row.ticket));
      for (const position of managedPositions) {
        const plan = sharedPlans.get(position.ticket);
        if (plan?.trailRule === 'STEP') await this.followStepTrade(session, account, plan, tick, position);
        else if (plan) await this.followSharedTrade(session, account, position, plan, tick);
      }
      if (usesSharedExit(session.strategyId) && !capitalGrowthActive(session)) {
        // Manual trades, and trades opened before the shared rules, keep the trailing they had.
        for (const position of ownRulePositions) {
          await this.applyTargetTrailing(session, account, position, positionCloseMarkPrice(position.side, tick), risk);
        }
        if (strategyOn) await this.enterSharedSetup(session, account, evaluation, tick);
        else this.noteStrategyOff(session);
        await this.saveSession(session);
        return;
      }

      if (managedPositions.length > 0) {
        const parallelCapitalGrowth = capitalGrowthAllowsConcurrentEntries(session);
        if (
          (signal === 'BUY' || signal === 'SELL')
          && botOpenPositions.length > 0
          && !isBasketMultiEntryStrategy(session.strategyId)
          && !parallelCapitalGrowth
        ) {
          const openNote = `Skip new entry — ${botOpenPositions.length} open bot position(s) on ${session.symbol}. Close them to take the next signal.`;
          if (session.lastError !== openNote) {
            session.lastError = openNote.slice(0, 240);
            this.appendLog(session, 'INFO', openNote);
          }
        }
        if (
          (signal === 'BUY' || signal === 'SELL')
          && capitalGrowthActive(session)
          && !capitalGrowthCanAddEntry(session, signal, botOpenPositions)
        ) {
          const max = session.capitalGrowthMaxOpen ?? 5;
          const openNote = `Growth: skip — max ${max} parallel entries (BUY+SELL total).`;
          if (session.lastError !== openNote) {
            session.lastError = openNote.slice(0, 240);
            this.appendLog(session, 'INFO', openNote);
          }
        }
        if ((signal === 'BUY' || signal === 'SELL') && isBasketMultiEntryStrategy(session.strategyId)) {
          const liveParams = mergeLiveStrategyParams(
            session.strategyId,
            session,
            session.strategyParams ?? {},
          );
          const maxPos = resolveZoneBasketParams(liveParams).maxPositionsOverride;
          const sameSide = managedPositions.filter((row) => row.side === signal).length;
          const opposite = managedPositions.some((row) => row.side !== signal);
          if (opposite || sameSide >= maxPos) {
            const openNote = opposite
              ? 'Basket: skip — opposite direction basket open.'
              : `Basket: skip — max ${maxPos} entries already open.`;
            if (session.lastError !== openNote) {
              session.lastError = openNote.slice(0, 240);
              this.appendLog(session, 'INFO', openNote);
            }
          }
        }
        const ownExits = this.usesOwnExits(session);
        for (const position of ownRulePositions) {
          const markPrice = positionCloseMarkPrice(position.side, tick);
          session.managedTradePlans = ((session.managedTradePlans ?? []) as ManagedTradePlan[]).map((plan) =>
            plan.ticket === position.ticket ? noteFavorablePrice(plan, markPrice) : plan,
          );
          if (session.strategyId === PD_MID_SWEEP_ID) {
            await this.pdMidSweepTarget1(session, account, position, markPrice);
          }
          if (session.strategyId === FVG_IFVG_ID && ownExits && !isManualTradeOrderComment(position.comment)) {
            await this.followFvgStep(session, account, position, tick);
          }
          if (!capitalGrowthActive(session) && (!ownExits || isManualTradeOrderComment(position.comment))) {
            await this.applyTargetTrailing(session, account, position, markPrice, risk);
          }
        }
        if (telegramActive && isFxSpotSessionOpen()) {
          await this.pollTelegramTargetReplies(session, tick.bid, tick.ask);
        }

        let closedAny = false;
        for (const position of ownRulePositions) {
          if (ownExits || isManualTradeOrderComment(position.comment)) continue;
          const markPrice = positionCloseMarkPrice(position.side, tick);
          const plan = findManagedTradePlan((session.managedTradePlans ?? []) as ManagedTradePlan[], position.ticket);
          // An AI re-entry is protected by its own SL: no early exit at X.
          if (plan && !plan.lossGuardAi && this.lossGuardEligible(session, managedPositions.length)) {
            if (await this.lossGuardMaybeExit(session, position, plan, markPrice)) {
              closedAny = true;
              continue;
            }
          }
          const profitProtectOn =
            !(session.enableTargetTrailing ?? true)
            && (session.enableProfitProtect ?? false);
          const retracePct = session.profitProtectRetracePct ?? 50;
          const bookPct = session.profitProtectBookPct ?? 50;
          // A loss-guard re-entry with profit protection on: book on the retrace, no minimum move (loss-guard.util.ts).
          if (plan && profitProtectOn && (plan.lossGuardCycles ?? 0) >= 1 && (session.lossGuardEnabled ?? false)) {
            if (await this.lossGuardReentryBook(session, position, plan, markPrice, retracePct)) closedAny = true;
            continue;
          }
          if (plan && profitProtectOn) {
            const minMfe = resolveProfitProtectMinMfe(plan, session, session.strategyId);
            const fullRetrace = session.profitProtectFullCloseRetracePct ?? 0;
            const fullClose = shouldFullCloseProfitProtect(
              plan,
              markPrice,
              minMfe,
              retracePct,
              fullRetrace,
            );
            const partialBook = !fullClose
              && shouldBookProfitProtect(plan, markPrice, minMfe, retracePct);
            if (!fullClose && !partialBook) continue;
            const level = profitProtectLevel(plan, retracePct);
            const partialVol = fullClose ? 0 : partialCloseVolume(position.volume, bookPct);
            const closeVol = fullClose ? position.volume : (partialVol > 0 ? partialVol : 0);
            const exitReason = fullClose ? 'PROFIT_PROTECT_FULL' : 'PROFIT_PROTECT';
            await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
              ticket: position.ticket,
              volume: closeVol,
              slippage: session.closeSlippage ?? 30,
            });
            const hits = levelHits(plan);
            const closedVol = closeVol > 0 ? closeVol : position.volume;
            await this.journal.recordClose({
              ownerId: String(session.ownerId),
              accountId: String(session.accountId),
              ticket: position.ticket,
              symbol: session.symbol,
              side: position.side,
              volume: closedVol,
              entryPrice: plan.entryPrice,
              exitPrice: markPrice,
              exitReason,
              stopLoss: plan.stopLoss,
              takeProfit1: plan.takeProfit1,
              takeProfit2: plan.takeProfit2,
              strategyId: session.strategyId,
              ...hits,
              highPrice: plan.highPrice ?? plan.maxFavorablePrice,
            });
            this.syncRangeTradeClose(session, {
              ticket: position.ticket,
              exitPrice: markPrice,
              exitReason,
            });
            const peak = plan.maxFavorablePrice ?? markPrice;
            if (!fullClose) {
              const updatedPlan: ManagedTradePlan = {
                ...plan,
                profitProtectPeakBooked: peak,
                maxFavorablePrice: markPrice,
              };
              session.managedTradePlans = ((session.managedTradePlans ?? []) as ManagedTradePlan[]).map((row) =>
                row.ticket === plan.ticket ? updatedPlan : row,
              );
            }
            if (!fullClose && level !== null && (session.profitProtectReEntryEnabled ?? false)) {
              const slPts = session.profitProtectReEntrySlPoints ?? 10;
              const reSl = position.side === 'BUY' ? level - slPts : level + slPts;
              session.reentryWatch = {
                side: position.side,
                entryPrice: level,
                symbol: session.symbol,
                stopLoss: reSl,
                takeProfit: plan.takeProfit3 ?? plan.takeProfit2,
                takeProfit1: plan.takeProfit1,
                takeProfit2: plan.takeProfit2,
                takeProfit3: plan.takeProfit3,
                source: 'profit_protect',
              };
            }
            session.lastTradeAt = new Date();
            session.lastOrderTicket = position.ticket;
            if (fullClose || closeVol <= 0) {
              session.managedTickets = (session.managedTickets ?? []).filter((t) => t !== position.ticket);
              session.managedTradePlans = (session.managedTradePlans ?? []).filter((p) => p.ticket !== position.ticket);
              closedAny = true;
            }
            this.appendLog(
              session,
              'CLOSE',
              closeVol > 0
                ? `Profit protect ${bookPct}% @ ${retracePct}% retrace ticket ${position.ticket} · peak ${peak} → floor ${level} · ${closedVol} lot @ ${markPrice} · re-entry watch ${level}`
                : `Profit protect full ticket ${position.ticket} · peak ${peak} → floor ${level} · exit ${markPrice}`,
            );
            continue;
          }

          const profitTarget = resolveCapitalGrowthMoneyTarget(session);
          const trailing = session.enableTargetTrailing ?? true;
          const growthBook = capitalGrowthActive(session);
          const hitMoneyTarget =
            profitTarget > 0
            && (!trailing || growthBook)
            && (position.profit ?? 0) >= profitTarget;
          const allowOpposite = (session.closeOnOppositeSignal ?? false) && !trailing;
          const oppositeExit = allowOpposite && isOppositeSignal(position.side, signal);
          if (!hitMoneyTarget && !oppositeExit) continue;

          const reason = hitMoneyTarget
            ? `Profit target $${profitTarget} reached (floating ${(position.profit ?? 0).toFixed(2)})`
            : `Opposite signal ${signal} vs open ${position.side}`;
          await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
            ticket: position.ticket,
            volume: 0,
            slippage: session.closeSlippage ?? 30,
          });
          if (plan) {
            const hits = levelHits(plan);
            await this.journal.recordClose({
              ownerId: String(session.ownerId),
              accountId: String(session.accountId),
              ticket: position.ticket,
              symbol: session.symbol,
              side: position.side,
              volume: session.volume,
              entryPrice: plan.entryPrice,
              exitPrice: markPrice,
              exitReason: hitMoneyTarget ? 'MONEY' : 'OPPOSITE',
              stopLoss: plan.stopLoss,
              takeProfit1: plan.takeProfit1,
              takeProfit2: plan.takeProfit2,
              strategyId: session.strategyId,
              ...hits,
              highPrice: plan.highPrice ?? plan.maxFavorablePrice,
            });
            this.syncRangeTradeClose(session, {
              ticket: position.ticket,
              exitPrice: markPrice,
              exitReason: hitMoneyTarget ? 'MONEY' : 'OPPOSITE',
            });
          }
          closedAny = true;
          session.lastTradeAt = new Date();
          session.lastOrderTicket = position.ticket;
          session.managedTickets = (session.managedTickets ?? []).filter((t) => t !== position.ticket);
          session.managedTradePlans = (session.managedTradePlans ?? []).filter((p) => p.ticket !== position.ticket);
          this.appendLog(session, 'CLOSE', `Closed ticket ${position.ticket} · ${reason}`);
        }

        if (closedAny) {
          session.tradesToday += 1;
          this.appendLog(session, 'INFO', `Executions today: ${session.tradesToday} (opens + closes)`);
        }
        if (managedPositions.length === 0) {
          session.pyramidSetup = undefined;
        } else if (!ownExits && strategyOn) {
          await this.tryPyramidAdds(session, account, botOpenPositions, tick.ask, tick.bid);
        }
        if (!strategyOn) {
          this.noteStrategyOff(session);
          await this.saveSession(session);
          return;
        }
        const zoneBasketParams = isBasketMultiEntryStrategy(session.strategyId)
          ? resolveZoneBasketParams(mergeLiveStrategyParams(session.strategyId ?? 'ZONE_BASKET', session, session.strategyParams ?? {}))
          : null;
        const zoneBasketCanAdd = Boolean(
          zoneBasketParams
          && (signal === 'BUY' || signal === 'SELL')
          && !botOpenPositions.some((row) => row.side !== signal)
          && botOpenPositions.filter((row) => row.side === signal).length < zoneBasketParams.maxPositionsOverride,
        );
        const capitalGrowthCanAdd = capitalGrowthCanAddEntry(session, signal, botOpenPositions);
        if (!zoneBasketCanAdd && !capitalGrowthCanAdd && botOpenPositions.length > 0) {
          if (session.reentryWatch?.source === 'loss_guard') {
            // A bot position is open again (the strategy took a new trade): the loss-guard wait is over.
            session.reentryWatch = undefined;
            this.appendLog(session, 'INFO', 'Loss guard: new bot position open, re-entry watch cleared.');
          }
          if (!ownExits && await this.tryReentry(session, account, tick.ask, tick.bid, risk)) {
            await this.saveSession(session);
            return;
          }
          await this.saveSession(session);
          return;
        }
        if (zoneBasketCanAdd) {
          this.appendLog(session, 'INFO', `Basket: adding entry ${managedPositions.length + 1}/${zoneBasketParams!.maxPositionsOverride}.`);
        }
        if (capitalGrowthCanAdd && botOpenPositions.length > 0) {
          this.appendLog(
            session,
            'INFO',
            `Growth: adding entry ${botOpenPositions.length + 1}/${session.capitalGrowthMaxOpen ?? 5}.`,
          );
        }
      }

      session.pyramidSetup = undefined;
      if (!strategyOn) {
        this.noteStrategyOff(session);
        await this.saveSession(session);
        return;
      }

      if (signal === 'BUY' || signal === 'SELL') {
        if (session.lastPaperSignal === signal && session.lastPaperExecutionId) {
          await this.saveSession(session);
          return;
        }
        if (session.lastPaperSignal && session.lastPaperSignal !== signal) {
          session.lastPaperSignal = undefined;
          session.lastPaperExecutionId = undefined;
        }
      }

      if (!this.usesOwnExits(session) && await this.tryReentry(session, account, tick.ask, tick.bid, risk)) {
        await this.saveSession(session);
        return;
      }

      if (evaluation && (signal === 'BUY' || signal === 'SELL')) {
        evaluation = this.augmentLiveEvaluationForSession(session, evaluation, botOpenPositions.length);
      }

      const skipSetupDedupe = capitalGrowthActive(session)
        && botOpenPositions.length < capitalGrowthMaxOpen(session);
      if (
        (signal === 'BUY' || signal === 'SELL')
        && isXauusdMrpcStrategyId(session.strategyId)
        && evaluation.alertKey
        && !skipSetupDedupe
        && this.goldScalpMt5SetupAlreadyTaken(session, evaluation.alertKey)
      ) {
        const signalTimeframe = session.strategyId === 'XAUUSD_MRPC_SCALP'
              ? 'M5'
              : session.strategyId === 'XAUUSD_MRPC_SWING'
                ? 'H1'
                : session.strategyId === 'XAUUSD_MRPC_SWING_H4'
                  ? 'H4'
                  : 'H4';
        const label = session.strategyId === 'XAUUSD_MRPC_SCALP'
          ? 'MRPC Scalp'
          : session.strategyId === 'XAUUSD_MRPC_SWING_H4'
            ? 'MRPC Swing H4'
            : session.strategyId === 'XAUUSD_MRPC_SWING'
              ? 'MRPC Swing H1'
              : 'Gold Scalp';
        const note = `${label}: setup ${evaluation.alertKey} already has an open bot position on this ${signalTimeframe} candle; duplicate entry skipped.`;
        if (!session.activityLog?.some((entry) => entry.message === note)) {
          this.appendLog(session, 'INFO', note);
        }
        await this.saveSession(session);
        return;
      }

      if (signal === 'HOLD') {
        if (
          session.reentryWatch
          && session.reentryWatch.source !== 'profit_protect'
          && session.reentryWatch.source !== 'loss_guard'
          && session.strategyId === 'EMA_200_CROSS'
        ) {
          session.reentryWatch = undefined;
        }
        const err = session.lastError ?? '';
        if (
          err.includes('Broker symbol specification is unavailable')
          || err.includes('No broker order was sent')
        ) {
          session.lastError = undefined;
        }
        this.maybeLogGrowthScanHeartbeat(session, 'HOLD', evaluation.note, botOpenPositions.length);
        await this.saveSession(session);
        return;
      }

      // Their signal stays on for the whole next candle: one setup is entered once, and only near the close of its
      // candle, because that close is the entry of the backtest.
      const ownExits = this.usesOwnExits(session);
      if (ownExits && evaluation.alertKey) {
        const late = (evaluation.setupAgeSec ?? 0) > entryWindowSeconds(evaluation.signalSec ?? 900);
        if (late || session.lastSetupKey === evaluation.alertKey) {
          if (late && session.lastSetupKey !== evaluation.alertKey) {
            const note = `Setup ${evaluation.alertKey} not taken: its candle closed too long ago, and the backtest enters only at that close.`;
            if (!session.activityLog?.some((entry) => entry.message === note)) this.appendLog(session, 'INFO', note);
          }
          await this.saveSession(session);
          return;
        }
      }

      const entryCooldownMs = ownExits ? 0 : resolveEntryCooldownMs(session);
      const lastEntryMs = (session.lastEntryAt ?? session.lastTradeAt)?.getTime();
      if (
        entryCooldownMs > 0
        && lastEntryMs
        && Date.now() - lastEntryMs < entryCooldownMs
      ) {
        await this.saveSession(session);
        return;
      }

      let challengeSnap: ChallengeRuntimeSnapshot | null = null;
      if (usesGold1000Challenge(session.strategyId)) {
        challengeSnap = await this.loadChallengeSnapshot(session);
        if (challengeSnap) {
          session.volume = challengeSnap.row.lotSize;
          if (challengeBlocksNewEntry(challengeSnap)) {
            const note = challengeSnap.blockReason ?? 'Challenge plan: no new trade slot.';
            if (session.lastError !== note) {
              session.lastError = note.slice(0, 240);
              this.appendLog(session, 'INFO', note);
            }
            await this.saveSession(session);
            return;
          }
        }
      }

      const usesSignalLevels = isSmcGoldStrategy(session.strategyId ?? '')
        || session.strategyId === 'EMA_200_CROSS'
        || session.strategyId === 'LIQUIDITY_SWEEP'
        || session.strategyId === 'SIDEWAYS_BREAKOUT_V2'
        || session.strategyId === 'SIDEWAYS_BREAKOUT_V3'
        || session.strategyId === 'SILVER_BULLET'
        || session.strategyId === 'VOLATILITY_BREAKOUT'
        || session.strategyId === 'XAUUSD_SESSION_BREAKOUT'
        || session.strategyId === 'BREAKOUT_RETEST_FIB'
        || isPdFvgStrategyId(session.strategyId)
        || session.strategyId === PD_MID_SWEEP_ID
        || session.strategyId === FVG_IFVG_ID
        || isXauusdMrpcStrategyId(session.strategyId)
        || session.strategyId === 'RANGE_TRADING'
        || session.strategyId === 'ZONE_BASKET'
        || session.strategyId === 'CANDLE_PATTERN_CONFIRM';
      const dbOnlyTakeProfits = this.usesDbOnlyTakeProfits(session) || capitalGrowthActive(session);
      const structural = usesSignalLevels
        && Boolean(evaluation.entryPrice && evaluation.stopLoss)
        && Boolean(
          evaluation.takeProfit
          || evaluation.takeProfit1
          || (dbOnlyTakeProfits && (evaluation.takeProfit1 ?? evaluation.takeProfit2)),
        );
      const levelEntry = structural
        ? evaluation.entryPrice!
        : resolveLevelEntryPrice({
          strategyId: session.strategyId ?? 'AI_MOMENTUM',
          side: signal,
          tickAsk: tick.ask,
          tickBid: tick.bid,
          lastBarClose: undefined,
        });
      const trailing = session.enableTargetTrailing ?? true;
      let exits: { stopLoss?: number; takeProfit?: number };
      let pendingPlan: ReturnType<typeof createManagedTradePlan> | undefined;
      let structuralSeed:
        | { side: 'BUY' | 'SELL'; entryPrice: number; stopLoss: number; takeProfit1: number; takeProfit2: number; takeProfit3: number }
        | undefined;
      if (structural) {
        const merged = mergeSessionTradeLevels({
          symbol: session.symbol,
          side: signal,
          entryPrice: levelEntry,
          risk: ownExits ? { ...risk, takeProfitPoints: 0, takeProfit2Points: 0, takeProfit3Points: 0 } : risk,
          catalogFallback: session.strategyParams,
          strategyLevels: {
            stopLoss: evaluation.stopLoss,
            takeProfit1: evaluation.takeProfit1,
            takeProfit2: evaluation.takeProfit2,
            takeProfit3: evaluation.takeProfit3 ?? evaluation.takeProfit,
          },
        });
        exits = dbOnlyTakeProfits
          ? { stopLoss: merged.stopLoss }
          : { stopLoss: merged.stopLoss, takeProfit: merged.takeProfit3 };
        structuralSeed = {
          side: signal,
          entryPrice: levelEntry,
          stopLoss: merged.stopLoss,
          takeProfit1: merged.takeProfit1,
          takeProfit2: merged.takeProfit2,
          takeProfit3: merged.takeProfit3,
        };
      } else if (trailing) {
        pendingPlan = createManagedTradePlan({
          ticket: 0,
          side: signal,
          entryPrice: levelEntry,
          symbol: session.symbol,
          risk,
          catalogFallback: session.strategyParams,
        });
        exits = { stopLoss: pendingPlan.stopLoss, takeProfit: pendingPlan.takeProfit3 ?? pendingPlan.takeProfit2 };
      } else {
        const merged = mergeSessionTradeLevels({
          symbol: session.symbol,
          side: signal,
          entryPrice: levelEntry,
          risk,
          catalogFallback: session.strategyParams,
        });
        exits = {
          stopLoss: merged.stopLoss,
          takeProfit: merged.takeProfit3,
        };
      }

      if (evaluation.note) this.appendLog(session, 'SIGNAL', evaluation.note.slice(0, 240));
      this.appendLog(
        session,
        'SIGNAL',
        `${session.strategyId ?? 'AI_MOMENTUM'} → ${signal}`,
      );
      const marketPrice = signal === 'BUY' ? tick.ask : tick.bid;
      if (exits.stopLoss) {
        const anchored = reanchorStopsToMarket({
          symbol: session.symbol,
          side: signal,
          levelEntry,
          marketPrice,
          stopLoss: exits.stopLoss,
          takeProfit: exits.takeProfit,
          takeProfit1: structuralSeed?.takeProfit1,
          takeProfit2: structuralSeed?.takeProfit2,
          takeProfit3: structuralSeed?.takeProfit3,
        });
        if (!stopsValidForBroker(signal, marketPrice, anchored.stopLoss, anchored.takeProfit, session.symbol)) {
          session.lastError = 'Stop/TP levels are invalid vs live price; retrying on the next cycle.';
          this.appendLog(session, 'INFO', session.lastError);
          await this.saveSession(session);
          return;
        }
        exits = { stopLoss: anchored.stopLoss, takeProfit: anchored.takeProfit ?? exits.takeProfit };
        if (structuralSeed) {
          structuralSeed = {
            ...structuralSeed,
            entryPrice: marketPrice,
            stopLoss: anchored.stopLoss,
            takeProfit1: anchored.takeProfit1 ?? structuralSeed.takeProfit1,
            takeProfit2: anchored.takeProfit2 ?? structuralSeed.takeProfit2,
            takeProfit3: anchored.takeProfit3 ?? structuralSeed.takeProfit3,
          };
        }
        if (pendingPlan) {
          pendingPlan = {
            ...pendingPlan,
            entryPrice: marketPrice,
            stopLoss: anchored.stopLoss,
            takeProfit1: anchored.takeProfit1 ?? pendingPlan.takeProfit1,
            takeProfit2: anchored.takeProfit2 ?? pendingPlan.takeProfit2,
            takeProfit3: anchored.takeProfit3 ?? pendingPlan.takeProfit3,
          };
        }
      }
      if (usesGold1000Challenge(session.strategyId)) {
        const forcedSl = challengeStopLossFromEntry(session.symbol, signal, marketPrice);
        exits = { ...exits, stopLoss: forcedSl };
        if (structuralSeed) structuralSeed = { ...structuralSeed, stopLoss: forcedSl };
        if (pendingPlan) pendingPlan = { ...pendingPlan, stopLoss: forcedSl };
      }
      if (
        session.strategyId === 'EMA_200_CROSS'
        && structural
        && exits.stopLoss
        && (dbOnlyTakeProfits || exits.takeProfit)
        && !this.isEmaCrossEntryReady(signal, levelEntry, tick.ask, tick.bid)
      ) {
        session.reentryWatch = {
          side: signal,
          entryPrice: levelEntry,
          symbol: session.symbol,
          stopLoss: exits.stopLoss,
          takeProfit: structuralSeed?.takeProfit3 ?? exits.takeProfit,
          takeProfit1: structuralSeed?.takeProfit1,
          takeProfit2: structuralSeed?.takeProfit2,
          takeProfit3: structuralSeed?.takeProfit3,
          alertKey: evaluation.alertKey,
          source: 'ema',
        };
        this.appendLog(session, 'INFO', `Waiting for ${signal} retest at EMA cross entry ${levelEntry}.`);
        await this.saveSession(session);
        return;
      }
      const pyramidOn = Boolean(session.enablePyramidLayers) && !ownExits && !usesGold1000Challenge(session.strategyId);
      const firstLayerVol = pyramidOn ? session.volume : undefined;
      const order = usesSignalLevels
        ? await this.placeSmcOrder(session, signal, levelEntry, exits.stopLoss, exits.takeProfit, dbOnlyTakeProfits, {
          volume: firstLayerVol,
        })
        : { ok: await this.queuePaperSignal(session, signal, levelEntry, exits.stopLoss, exits.takeProfit, 'signal') };
      if (
        order.ok
        && telegramActive
        && isFxSpotSessionOpen()
        && order.ticket
        && order.fill !== undefined
        && structuralSeed
      ) {
        await this.notifyTelegramOnMt5Fill(session, {
          side: signal,
          ticket: order.ticket,
          fillPrice: order.fill,
          stopLoss: structuralSeed.stopLoss,
          takeProfit1: structuralSeed.takeProfit1,
          takeProfit2: structuralSeed.takeProfit2,
          takeProfit3: structuralSeed.takeProfit3,
          signalAlertKey: evaluation.alertKey,
        });
      }
      if (order.ok && ownExits) session.lastSetupKey = evaluation.alertKey;
      if (order.ok && session.strategyId === 'RANGE_TRADING') {
        const liveMode = account.liveTradingEnabled === true && account.tradingMode === 'LIVE';
        const alertKey = evaluation.alertKey;
        const zoneId = alertKey?.includes(':') ? alertKey.split(':').slice(0, -2).join(':') : undefined;
        void this.rangeTrading
          .recordOpenTrade({
            ownerId: String(session.ownerId),
            accountId: String(session.accountId),
            symbol: session.symbol,
            signalId: alertKey,
            zoneId,
            side: signal,
            volume: firstLayerVol ?? session.volume,
            mode: liveMode ? 'LIVE' : 'PAPER',
            ticket: order.ticket,
            entryPrice: order.fill ?? marketPrice,
            plannedStopLoss: structuralSeed?.stopLoss ?? evaluation.stopLoss,
            plannedTakeProfit: structuralSeed?.takeProfit1 ?? evaluation.takeProfit1 ?? evaluation.takeProfit,
          })
          .catch((error) => this.logger.warn(`Range trade log failed: ${error instanceof Error ? error.message : error}`));
      }
      if (order.ok && session.strategyId === 'ZONE_BASKET') {
        const liveMode = account.liveTradingEnabled === true && account.tradingMode === 'LIVE';
        const alertKey = evaluation.alertKey;
        const zoneId = alertKey?.includes(':') ? alertKey.split(':').slice(0, -2).join(':') : alertKey ?? 'ZB';
        void this.zoneBasket
          .recordOpenTrade({
            ownerId: String(session.ownerId),
            accountId: String(session.accountId),
            symbol: session.symbol,
            signalId: alertKey,
            zoneId,
            side: signal,
            volume: firstLayerVol ?? session.volume,
            mode: liveMode ? 'LIVE' : 'PAPER',
            ticket: order.ticket,
            entryPrice: order.fill ?? marketPrice,
            plannedStopLoss: structuralSeed?.stopLoss ?? evaluation.stopLoss,
            plannedTakeProfit: structuralSeed?.takeProfit1 ?? evaluation.takeProfit1 ?? evaluation.takeProfit,
          })
          .catch((error) => this.logger.warn(`Zone basket trade log failed: ${error instanceof Error ? error.message : error}`));
      }
      if (order.ok && session.strategyId === 'CANDLE_PATTERN_CONFIRM') {
        const liveMode = account.liveTradingEnabled === true && account.tradingMode === 'LIVE';
        const alertKey = evaluation.alertKey;
        const zoneId = alertKey?.includes(':') ? alertKey.split(':')[1] ?? alertKey : alertKey ?? 'CANDLE';
        void this.candlePattern
          .recordOpenTrade({
            ownerId: String(session.ownerId),
            accountId: String(session.accountId),
            symbol: session.symbol,
            signalId: alertKey,
            zoneId,
            side: signal,
            volume: firstLayerVol ?? session.volume,
            mode: liveMode ? 'LIVE' : 'PAPER',
            ticket: order.ticket,
            entryPrice: order.fill ?? marketPrice,
            plannedStopLoss: structuralSeed?.stopLoss ?? evaluation.stopLoss,
            plannedTakeProfit: structuralSeed?.takeProfit1 ?? evaluation.takeProfit1 ?? evaluation.takeProfit,
          })
          .catch((error) => this.logger.warn(`Candle pattern trade log failed: ${error instanceof Error ? error.message : error}`));
      }
      if (order.ok && structuralSeed && session.lastOrderTicket) {
        const plan = createStructuralManagedTradePlan({
          ticket: session.lastOrderTicket,
          ...structuralSeed,
          setupKey: evaluation.alertKey,
        });
        session.managedTradePlans = [
          ...((session.managedTradePlans ?? []) as ManagedTradePlan[]).filter((row) => row.ticket !== plan.ticket),
          plan,
        ];
        await this.syncBrokerStops(
          account,
          session.lastOrderTicket,
          dbOnlyTakeProfits
            ? { stopLoss: plan.stopLoss }
            : { stopLoss: plan.stopLoss, takeProfit: plan.takeProfit3 ?? plan.takeProfit2 },
        );
        if (pyramidOn) {
          session.pyramidSetup = createPyramidSetup({
            side: structuralSeed.side,
            fillPrice: order.fill ?? marketPrice,
            takeProfit1: structuralSeed.takeProfit1,
            takeProfit2: structuralSeed.takeProfit2,
            takeProfit3: structuralSeed.takeProfit3,
            primaryTicket: session.lastOrderTicket,
          });
          this.appendLog(
            session,
            'INFO',
            `Pyramid L1/${resolvePyramidMaxLayers(session.pyramidMaxLayers)} · ${firstLayerVol} lots @ ${order.fill ?? marketPrice} · add-ons every +${resolvePyramidStepPoints(session.pyramidStepPoints)} pts`,
          );
        }
      } else if (order.ok && pyramidOn && pendingPlan && session.lastOrderTicket) {
        const plan = createStructuralManagedTradePlan({
          ticket: session.lastOrderTicket,
          side: pendingPlan.side,
          entryPrice: order.fill ?? marketPrice,
          stopLoss: pendingPlan.stopLoss,
          takeProfit1: pendingPlan.takeProfit1,
          takeProfit2: pendingPlan.takeProfit2,
          takeProfit3: pendingPlan.takeProfit3 ?? pendingPlan.takeProfit2,
        });
        session.managedTradePlans = [
          ...((session.managedTradePlans ?? []) as ManagedTradePlan[]).filter((row) => row.ticket !== plan.ticket),
          plan,
        ];
        await this.syncBrokerStops(
          account,
          session.lastOrderTicket,
          dbOnlyTakeProfits
            ? { stopLoss: plan.stopLoss }
            : { stopLoss: plan.stopLoss, takeProfit: plan.takeProfit3 ?? plan.takeProfit2 },
        );
        session.pyramidSetup = createPyramidSetup({
          side: plan.side,
          fillPrice: order.fill ?? marketPrice,
          takeProfit1: plan.takeProfit1,
          takeProfit2: plan.takeProfit2,
          takeProfit3: plan.takeProfit3 ?? plan.takeProfit2,
          primaryTicket: session.lastOrderTicket,
        });
        this.appendLog(
          session,
          'INFO',
            `Pyramid L1/${resolvePyramidMaxLayers(session.pyramidMaxLayers)} · ${firstLayerVol} lots @ ${order.fill ?? marketPrice} · add-ons every +${resolvePyramidStepPoints(session.pyramidStepPoints)} pts`,
        );
      }
      if (order.ok && session.strategyId === 'AI_MOMENTUM') {
        session.referenceAsk = tick.ask;
      }
      await this.saveSession(session);
    } catch (error) {
      const message = this.readError(error).slice(0, 240);
      session.lastError = message;
      if (this.isTransientMetaRpcCycleError(message)) {
        this.appendLog(
          session,
          'INFO',
          `${message} Skipped this cycle — engine will retry. Avoid large backtests while auto-trade is on.`,
        );
      } else {
        session.lastSignal = 'HOLD';
        session.lastSignalAt = new Date();
        this.appendLog(session, 'ERROR', message);
      }
      await this.saveSession(session);
    }
  }

  private isTransientMetaRpcCycleError(message: string): boolean {
    return /failed or timed out|timed out|terminal is busy|TERMINAL_SCRIPT_NOT_POLLING|price history timed out/i.test(
      message,
    );
  }

  private syncRangeTradeClose(
    session: AutoTradeDocument,
    input: { ticket: number; exitPrice: number; exitReason: string },
  ) {
    if (session.strategyId === 'RANGE_TRADING') {
      this.rangeTrading.closeFromJournal({
        ownerId: String(session.ownerId),
        accountId: String(session.accountId),
        ticket: input.ticket,
        symbol: session.symbol,
        exitPrice: input.exitPrice,
        exitReason: input.exitReason,
      });
      return;
    }
    if (session.strategyId === 'ZONE_BASKET') {
      this.zoneBasket.closeFromJournal({
        ownerId: String(session.ownerId),
        accountId: String(session.accountId),
        ticket: input.ticket,
        symbol: session.symbol,
        exitPrice: input.exitPrice,
        exitReason: input.exitReason,
      });
    }
    if (session.strategyId === 'CANDLE_PATTERN_CONFIRM') {
      this.candlePattern.closeFromJournal({
        ownerId: String(session.ownerId),
        accountId: String(session.accountId),
        ticket: input.ticket,
        symbol: session.symbol,
        exitPrice: input.exitPrice,
        exitReason: input.exitReason,
      });
    }
  }

  private async tryCloseZoneBasket(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    managedPositions: Array<{ ticket: number; side: 'BUY' | 'SELL'; profit?: number }>,
    bid: number,
    ask: number,
  ): Promise<boolean> {
    if (managedPositions.length === 0) return false;
    const liveParams = mergeLiveStrategyParams(
      session.strategyId ?? 'ZONE_BASKET',
      session,
      session.strategyParams ?? {},
    );
    const { basketProfitTargetUsd, basketMaxLossUsd } = resolveZoneBasketParams(liveParams);
    const netUsd = managedPositions.reduce((sum, row) => sum + (row.profit ?? 0), 0);
    if (netUsd < basketProfitTargetUsd && netUsd > -basketMaxLossUsd) return false;
    const reason = netUsd >= basketProfitTargetUsd ? 'MONEY' : 'SL';
    const logReason = netUsd >= basketProfitTargetUsd ? 'BASKET_TARGET' : 'BASKET_STOP';
    for (const position of managedPositions) {
      await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
        ticket: position.ticket,
        volume: 0,
        slippage: session.closeSlippage ?? 30,
      });
      const exitPrice = position.side === 'BUY' ? bid : ask;
      await this.journal.recordClose({
        ownerId: String(session.ownerId),
        accountId: String(session.accountId),
        ticket: position.ticket,
        symbol: session.symbol,
        side: position.side,
        volume: session.volume,
        entryPrice: 0,
        exitPrice,
        exitReason: reason,
        tp1Hit: false,
        tp2Hit: false,
        strategyId: session.strategyId,
      });
      this.syncRangeTradeClose(session, { ticket: position.ticket, exitPrice, exitReason: logReason });
    }
    this.appendLog(session, 'CLOSE', `Basket ${logReason} · net ≈ $${netUsd.toFixed(2)} · closed ${managedPositions.length} leg(s).`);
    return true;
  }

  private async brokerClosePrice(account: BrokerAccountDocument, ticket: number): Promise<number | undefined> {
    try {
      const rows = await this.connections.tradeHistory(account.platform, account.terminalId!, { pageSize: 120 });
      const price = rows.find((row) => row.ticket === ticket && (row.closedAt ?? 0) > 0)?.priceClose;
      return price && price > 0 ? price : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Trades of the backtest's rules: SL and target are at the broker, and the SL is moved here. `quick` is the pass
   * between two full cycles: it only looks at the price, without loading candles.
   */
  private async followSharedTrade(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    position: { ticket: number; side: 'BUY' | 'SELL' },
    plan: ManagedTradePlan,
    tick: { bid: number; ask: number },
    quick = false,
  ) {
    const nowSec = Math.floor(Date.now() / 1000);
    const spread = Math.max(0, tick.ask - tick.bid);
    const load = (timeframe: number, maxBars: number) => this.connections.priceHistory(account.platform, account.terminalId!, {
      symbol: session.symbol, timeframe, maxBars,
    });
    let stopLoss = plan.stopLoss;
    let best = plan.trailBest;
    if (plan.trailRule === 'PEAK' && nowSec >= (plan.trailFromSec ?? 0)) {
      const step = followPeakTrail(plan, { nowSec, ...tick, symbol: session.symbol, bars: quick ? undefined : await load(1, 5) });
      if (step) ({ best, stopLoss } = step);
    } else if (plan.trailRule === 'ATR' && !quick) {
      const signalSec = plan.signalSec ?? 300;
      const timeframe = Number(Object.keys(MT5_TF_SECONDS).find((code) => MT5_TF_SECONDS[Number(code)] === signalSec) ?? signalSec / 60);
      const bars = await load(timeframe, SHARED_LIVE_BARS);
      const params = mergeStrategyParams('VOLATILITY_BREAKOUT', session.strategyId === 'VOLATILITY_BREAKOUT' ? session.strategyParams : {});
      stopLoss = followAtrTrail(plan, completedBars(bars, signalSec, nowOnBarClock(bars, nowSec)), params, spread);
    } else return;
    const save = (level: number) => {
      const next: ManagedTradePlan = { ...plan, trailBest: best, stopLoss: level };
      session.managedTradePlans = ((session.managedTradePlans ?? []) as ManagedTradePlan[]).map((row) => (row.ticket === plan.ticket ? next : row));
      this.syncTelegramThreadStops(session, next);
    };
    if (stopLoss === plan.stopLoss) {
      if (best !== plan.trailBest) save(plan.stopLoss);
      return;
    }
    const markPrice = positionCloseMarkPrice(position.side, tick);
    if ((markPrice - stopLoss) * (position.side === 'BUY' ? 1 : -1) <= 0) {
      await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
        ticket: position.ticket, volume: 0, slippage: session.closeSlippage ?? 30,
      });
      save(stopLoss);
      this.appendLog(session, 'CLOSE', `Ticket ${position.ticket} · price is back at the trailing SL ${stopLoss}, closed at market.`);
      return;
    }
    // Too close for the broker, or refused: only the best price is kept, so the next pass tries again.
    if (stopTooClose(position.side, markPrice, stopLoss) || !(await this.syncBrokerStops(account, position.ticket, { stopLoss, takeProfit: planTarget(plan) }))) {
      save(plan.stopLoss);
      return;
    }
    save(stopLoss);
    // The quick pass moves the SL often: its steps would push everything else out of the log.
    if (!quick) this.appendLog(session, 'INFO', `Ticket ${position.ticket} · trailing SL ${stopLoss}`);
  }

  /**
   * SL trail (sl-trail.ts): when the price reaches the step, half is closed (when the lot can be split) and the SL of the
   * rest moves to the entry; the target stays at the broker. Without `position` this is the quick pass between two full
   * cycles: it only looks at the price. Every part is tried again until the broker accepts it.
   */
  private async followStepTrade(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    plan: ManagedTradePlan,
    tick: { bid: number; ask: number },
    position?: { volume: number },
  ) {
    const buy = plan.side === 'BUY';
    const markPrice = positionCloseMarkPrice(plan.side, tick);
    let next = plan;
    const save = (change: Partial<ManagedTradePlan>) => {
      next = { ...next, ...change };
      session.managedTradePlans = ((session.managedTradePlans ?? []) as ManagedTradePlan[]).map((row) => (row.ticket === plan.ticket ? next : row));
    };
    if (!plan.tp1Booked && (position || (!plan.stepTries && plan.lots))) {
      const bars = position
        ? await this.connections.priceHistory(account.platform, account.terminalId!, { symbol: session.symbol, timeframe: 1, maxBars: 5 })
        : undefined;
      if (!plan.stepTries && !stepReached(plan, { nowSec: Math.floor(Date.now() / 1000), ...tick, bars })) return;
      const volume = position?.volume ?? plan.lots!;
      // Smaller than at the fill: the half was closed by an order whose answer was lost, or the user closed a part.
      const closedBefore = plan.lots !== undefined && volume < plan.lots - 0.0005;
      const half = closedBefore ? 0 : partialCloseVolume(volume, 50);
      let failed = false;
      if (half > 0) {
        try {
          await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
            ticket: plan.ticket, volume: half, slippage: session.closeSlippage ?? 30,
          });
        } catch (error) {
          failed = true;
          const stepTries = (plan.stepTries ?? 0) + 1;
          save({ stepTries, ...(stepTries >= STEP_TRIES ? { tp1Booked: true } : {}) });
          this.appendLog(session, 'ERROR', `SL trail: half close failed, ticket ${plan.ticket}: ${this.readError(error).slice(0, 160)}`);
        }
      }
      const share = failed ? 0 : closedBefore ? 1 - volume / plan.lots! : half / volume;
      if (!failed) save({ tp1Booked: true, ...(share > 0 ? { bookedPrice: markPrice, bookedShare: share } : {}) });
      const did = failed ? 'half not closed yet' : closedBefore ? 'half already closed' : half > 0 ? `closed ${half} of ${volume} lots` : `${volume} lots cannot be split, kept open`;
      this.appendLog(session, 'INFO', `Ticket ${plan.ticket} · SL trail: ${plan.stepTarget} reached · ${did} · SL to entry ${plan.entryPrice}.`);
    }
    if (!next.tp1Booked && !next.stepTries) return;
    const dir = buy ? 1 : -1;
    if ((plan.stopLoss - plan.entryPrice) * dir >= -1e-9) return;
    if ((markPrice - plan.entryPrice) * dir <= 0) {
      await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
        ticket: plan.ticket, volume: 0, slippage: session.closeSlippage ?? 30,
      });
      save({ stopLoss: plan.entryPrice });
      this.appendLog(session, 'CLOSE', `Ticket ${plan.ticket} · SL trail: price is back at the entry ${plan.entryPrice}, closed at market.`);
      return;
    }
    // Too close for the broker, or refused: tried again on the next pass.
    if (stopTooClose(plan.side, markPrice, plan.entryPrice)) return;
    if (!(await this.syncBrokerStops(account, plan.ticket, { stopLoss: plan.entryPrice, takeProfit: planTarget(plan) }))) return;
    save({ stopLoss: plan.entryPrice });
    this.syncTelegramThreadStops(session, next);
  }

  /** FVG + IFVG: the switch as it is when the trade is first seen holds for the whole trade. */
  private async followFvgStep(
    session: AutoTradeDocument, account: BrokerAccountDocument, position: { ticket: number; volume: number }, tick: { bid: number; ask: number },
  ) {
    const plans = (session.managedTradePlans ?? []) as ManagedTradePlan[];
    let plan = plans.find((row) => row.ticket === position.ticket);
    if (!plan || !(plan.takeProfit1 > 0) || !(plan.entryPrice > 0)) return;
    if (!plan.trailRule) {
      plan = {
        ...plan, lots: position.volume, filledAtSec: Math.floor((session.lastTradeAt?.getTime() ?? Date.now()) / 1000),
        ...(slTrailOn(session.strategyParams) ? { trailRule: 'STEP' as const, exitTarget: 'TP2' as const, stepTarget: plan.takeProfit1 } : { trailRule: 'NONE' as const }),
      };
      const known = plan;
      session.managedTradePlans = plans.map((row) => (row.ticket === known.ticket ? known : row));
    }
    if (plan.trailRule === 'STEP') await this.followStepTrade(session, account, plan, tick, position);
  }

  private trailPassRunning = false;

  /** Between two full cycles: keeps the trailing SL of open trades near the price, because the backtest does so too. */
  async runSharedTrails() {
    if (this.trailPassRunning) return;
    this.trailPassRunning = true;
    try {
      const rows = await this.sessions.find({ 'managedTradePlans.trailRule': { $in: ['PEAK', 'STEP'] } }).select('_id').limit(80).exec();
      await Promise.all(rows.map((row) => this.withSessionRunLock(String(row.id), () => this.followSharedTrails(String(row.id)))
        .catch((error) => this.logger.debug(`Trailing pass: ${error instanceof Error ? error.message : error}`))));
    } catch (error) {
      this.logger.warn(`Trailing pass failed: ${error instanceof Error ? error.message : error}`);
    } finally {
      this.trailPassRunning = false;
    }
  }

  private async followSharedTrails(sessionId: string) {
    const session = await this.sessions.findById(sessionId).exec();
    const nowSec = Math.floor(Date.now() / 1000);
    const plans = ((session?.managedTradePlans ?? []) as ManagedTradePlan[])
      .filter((plan) => (plan.trailRule === 'PEAK' || plan.trailRule === 'STEP') && nowSec >= (plan.trailFromSec ?? 0));
    if (!session || !plans.length) return;
    const account = await this.accounts.findOne({ _id: session.accountId, ownerId: session.ownerId }).exec();
    if (!account?.terminalId || account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED') return;
    const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId, session.symbol);
    const before = session.managedTradePlans;
    for (const plan of plans) {
      if (plan.trailRule === 'STEP') await this.followStepTrade(session, account, plan, tick);
      else await this.followSharedTrade(session, account, plan, plan, tick, true);
    }
    if (session.managedTradePlans !== before) await this.saveSession(session);
  }

  /** Shared exit rules: enters each setup once, at the open of its candle, with the exit chosen by the user. */
  private async enterSharedSetup(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    evaluation: LiveSignalEvaluation,
    tick: { bid: number; ask: number },
  ) {
    const plans = (session.managedTradePlans ?? []) as ManagedTradePlan[];
    const entry = sharedEntry({
      symbol: session.symbol, evaluation, exitMode: session.exitMode,
      lastSetupKey: session.lastSetupKey, openSetupKeys: plans.map((row) => row.setupKey), tick,
      strategyId: session.strategyId, params: session.strategyParams,
    });
    if (!entry.take) {
      if (!entry.note) return;
      // Said once: the setup is over for auto trade.
      session.lastSetupKey = evaluation.alertKey;
      this.appendLog(session, 'INFO', entry.note);
      return;
    }
    const challenge = usesGold1000Challenge(session.strategyId) ? await this.loadChallengeSnapshot(session) : null;
    if (challenge && challengeBlocksNewEntry(challenge)) {
      session.lastSetupKey = entry.key;
      this.appendLog(session, 'INFO', challenge.blockReason ?? 'Challenge plan: no new trade slot.');
      return;
    }
    if (challenge) session.volume = challenge.row.lotSize;
    if (evaluation.note) this.appendLog(session, 'SIGNAL', evaluation.note.slice(0, 240));
    const order = await this.placeSmcOrder(
      session, entry.side, entry.plan.entryPrice, entry.plan.stopLoss, entry.target, entry.target === undefined,
    );
    if (!order.ok) return;
    session.lastSetupKey = entry.key;
    if (!order.ticket) return;
    const filledAtSec = Math.floor(Date.now() / 1000);
    let plan: ManagedTradePlan = { ...entry.plan, ticket: order.ticket, filledAtSec, lots: session.volume };
    const atFill: ManagedTradePlan = { ...planAtFill(session.symbol, entry.plan, order.fill ?? entry.plan.entryPrice), ticket: order.ticket, filledAtSec, lots: session.volume };
    if (atFill.entryPrice !== plan.entryPrice) {
      const synced = await this.syncBrokerStops(account, order.ticket, { stopLoss: atFill.stopLoss, takeProfit: planTarget(atFill) });
      plan = synced ? atFill : { ...plan, entryPrice: atFill.entryPrice };
    }
    session.managedTradePlans = [...plans.filter((row) => row.ticket !== plan.ticket), plan];
    if (session.strategyId !== 'RANGE_TRADING') return;
    void this.rangeTrading
      .recordOpenTrade({
        ownerId: String(session.ownerId),
        accountId: String(session.accountId),
        symbol: session.symbol,
        signalId: entry.key,
        side: entry.side,
        volume: session.volume,
        mode: account.liveTradingEnabled === true && account.tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
        ticket: plan.ticket,
        entryPrice: plan.entryPrice,
        plannedStopLoss: plan.stopLoss,
        plannedTakeProfit: planTarget(plan),
      })
      .catch((error) => this.logger.warn(`Range trade log failed: ${error instanceof Error ? error.message : error}`));
  }

  private async settleClosedPlans(
    session: AutoTradeDocument,
    openTickets: number[],
    bid: number,
    ask: number,
    account: BrokerAccountDocument,
  ) {
    const open = new Set(openTickets);
    const plans = (session.managedTradePlans ?? []) as ManagedTradePlan[];
    for (const plan of plans) {
      if (open.has(plan.ticket)) continue;
      // Under the shared rules the report must show the real exit, not the price up to 45 seconds later.
      const real = plan.exitMode ? await this.brokerClosePrice(account, plan.ticket) : undefined;
      const exitPrice = real ?? (plan.side === 'BUY' ? bid : ask);
      const reason = classifyBrokerExit(plan, exitPrice);
      const hits = levelHits(plan);
      await this.journal.recordClose({
        ownerId: String(session.ownerId),
        accountId: String(session.accountId),
        ticket: plan.ticket,
        symbol: session.symbol,
        side: plan.side,
        volume: session.volume,
        entryPrice: plan.entryPrice,
        exitPrice,
        exitReason: reason,
        stopLoss: plan.stopLoss,
        takeProfit1: plan.takeProfit1,
        takeProfit2: plan.takeProfit2,
        strategyId: session.strategyId,
        ...hits,
        highPrice: plan.highPrice ?? plan.maxFavorablePrice,
        ...(plan.bookedPrice && plan.bookedShare ? { booked: { price: plan.bookedPrice, share: plan.bookedShare } } : {}),
      });
      this.syncRangeTradeClose(session, { ticket: plan.ticket, exitPrice, exitReason: reason });
      this.appendLog(session, 'CLOSE', `Ticket ${plan.ticket} closed on broker · ${reason} @ ${exitPrice}`);
    }
  }


  /** Loss guard runs on single-position strategies only (baskets, growth slots and stacked entries are skipped). */
  private lossGuardEligible(session: AutoTradeDocument, managedCount: number): boolean {
    if (!(session.lossGuardEnabled ?? false)) return false;
    if (managedCount !== 1) return false;
    if (isBasketMultiEntryStrategy(session.strategyId)) return false;
    if (capitalGrowthActive(session)) return false;
    return true;
  }

  private lossGuardSettings(session: AutoTradeDocument) {
    return normalizeLossGuard({
      enabled: session.lossGuardEnabled ?? false,
      bufferMode: session.lossGuardBufferMode === 'usd' ? 'usd' : 'pips',
      bufferPips: session.lossGuardBufferPips ?? 30,
      bufferUsdPer001: session.lossGuardBufferUsd ?? 1,
      reEntryDelaySec: session.lossGuardReEntryDelaySec ?? 10,
      aiReentry: session.lossGuardAiReentry ?? false,
      aiReentrySlPoints: session.lossGuardAiSlPoints ?? 5,
      aiReentryMinScore: session.lossGuardAiMinScore ?? 5,
    });
  }

  /**
   * Re-entry trade: 0.01 lot closes in full, more books half and the rest runs on. After a full close the cycle
   * goes on: the next re-entry waits for the price to pass this peak again (or the usual rule below X).
   * Returns true when the position closed in full.
   */
  private async lossGuardReentryBook(
    session: AutoTradeDocument,
    position: { ticket: number; side: 'BUY' | 'SELL'; volume: number },
    plan: ManagedTradePlan,
    markPrice: number,
    retracePct: number,
  ): Promise<boolean> {
    const peak = peakFavorableFromMark(position.side, plan.maxFavorablePrice ?? plan.entryPrice, markPrice);
    const setPlan = (next: ManagedTradePlan) => {
      session.managedTradePlans = ((session.managedTradePlans ?? []) as ManagedTradePlan[]).map((row) =>
        row.ticket === plan.ticket ? next : row,
      );
    };
    if (peak !== plan.maxFavorablePrice) setPlan({ ...plan, maxFavorablePrice: peak });
    const book = lossGuardReentryShouldBook({
      side: position.side,
      symbol: session.symbol,
      entryPrice: plan.entryPrice,
      peak,
      mark: markPrice,
      retracePct,
      bookedPeak: plan.profitProtectPeakBooked,
    });
    if (!book) return false;
    const closeVol = lossGuardReentryBookVolume(position.volume, 50);
    try {
      await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
        ticket: position.ticket,
        volume: closeVol,
        slippage: session.closeSlippage ?? 30,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.appendLog(session, 'ERROR', `Loss guard re-entry book failed ticket ${position.ticket}: ${msg.slice(0, 120)}`);
      return false;
    }
    const full = closeVol <= 0;
    await this.journal.recordClose({
      ownerId: String(session.ownerId),
      accountId: String(session.accountId),
      ticket: position.ticket,
      symbol: session.symbol,
      side: position.side,
      volume: full ? position.volume : closeVol,
      entryPrice: plan.entryPrice,
      exitPrice: markPrice,
      exitReason: full ? 'PROFIT_PROTECT_FULL' : 'PROFIT_PROTECT',
      stopLoss: plan.stopLoss,
      takeProfit1: plan.takeProfit1,
      takeProfit2: plan.takeProfit2,
      strategyId: session.strategyId,
      ...levelHits(plan),
      highPrice: plan.highPrice ?? plan.maxFavorablePrice,
    });
    this.syncRangeTradeClose(session, {
      ticket: position.ticket,
      exitPrice: markPrice,
      exitReason: full ? 'PROFIT_PROTECT_FULL' : 'PROFIT_PROTECT',
    });
    session.lastTradeAt = new Date();
    if (!full) {
      setPlan({ ...plan, profitProtectPeakBooked: peak, maxFavorablePrice: markPrice });
      this.appendLog(session, 'CLOSE', `Loss guard re-entry half booked ticket ${position.ticket} · ${closeVol} lot @ ${markPrice} (peak ${peak})`);
      return false;
    }
    session.managedTickets = (session.managedTickets ?? []).filter((t) => t !== position.ticket);
    session.managedTradePlans = ((session.managedTradePlans ?? []) as ManagedTradePlan[]).filter((p) => p.ticket !== position.ticket);
    if (plan.lossGuardExitPrice && plan.lossGuardStopLoss) {
      session.reentryWatch = {
        side: position.side,
        entryPrice: plan.lossGuardExitPrice,
        symbol: session.symbol,
        stopLoss: plan.lossGuardStopLoss,
        takeProfit: plan.takeProfit3 ?? plan.takeProfit2,
        takeProfit1: plan.takeProfit1,
        takeProfit2: plan.takeProfit2,
        takeProfit3: plan.takeProfit3,
        source: 'loss_guard',
        lossGuard: {
          exitPrice: plan.lossGuardExitPrice,
          stopLoss: plan.lossGuardStopLoss,
          takeProfit: plan.takeProfit3 ?? plan.takeProfit2,
          exitedAt: new Date(),
          cycles: plan.lossGuardCycles ?? 0,
          reentryLevel: peak,
        },
      };
    }
    this.appendLog(
      session,
      'CLOSE',
      `Loss guard re-entry closed in profit ticket ${position.ticket} @ ${markPrice} (peak ${peak}) · next re-entry past ${peak}`,
    );
    this.pushNotify.notifyOwner(String(session.ownerId), {
      title: `Profit protect · ${session.symbol} ${position.side} closed in profit`,
      body: `Re-entry closed at ${markPrice} (peak ${peak}). Next re-entry when the price passes ${peak} again.`,
      kind: 'success',
      source: 'auto-trade',
      href: '/auto-trade',
      dedupKey: `lg:auto:book:${String(session._id)}:${position.ticket}`,
    });
    return true;
  }

  /** Close the whole position at the fixed exit level while the broker SL is still wider; then watch to re-enter. */
  private async lossGuardMaybeExit(
    session: AutoTradeDocument,
    position: { ticket: number; side: 'BUY' | 'SELL'; volume: number; stopLoss?: number },
    plan: ManagedTradePlan,
    markPrice: number,
  ): Promise<boolean> {
    const settings = this.lossGuardSettings(session);
    let exitPrice = plan.lossGuardExitPrice;
    let stopLoss = plan.lossGuardStopLoss;
    if (!(exitPrice && exitPrice > 0) || !(stopLoss && stopLoss > 0)) {
      const value = settings.bufferMode === 'usd'
        ? await this.brokerAccounts.symbolMoneyValue(String(session.ownerId), String(session.accountId), session.symbol)
        : null;
      const levels = lossGuardLevels({
        side: position.side,
        symbol: session.symbol,
        entryPrice: plan.entryPrice,
        stopLoss: plan.baselineStopLoss ?? plan.stopLoss,
        distance: lossGuardDistance(settings, session.symbol, value),
        value,
      });
      if (!levels) return false;
      exitPrice = levels.exitPrice;
      stopLoss = levels.stopLoss;
      session.managedTradePlans = ((session.managedTradePlans ?? []) as ManagedTradePlan[]).map((row) =>
        row.ticket === plan.ticket ? { ...row, lossGuardExitPrice: exitPrice, lossGuardStopLoss: stopLoss } : row,
      );
    }
    if (!exitPrice || !stopLoss) return false;
    const liveSl = position.stopLoss && position.stopLoss > 0 ? position.stopLoss : plan.stopLoss;
    if (!lossGuardStopStillWide(position.side, liveSl, exitPrice)) return false;
    if (!lossGuardShouldExit(position.side, markPrice, exitPrice)) return false;

    try {
      await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
        ticket: position.ticket,
        volume: 0,
        slippage: session.closeSlippage ?? 30,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.appendLog(session, 'INFO', `Loss guard close failed ticket ${position.ticket}: ${msg.slice(0, 120)}`);
      return false;
    }
    await this.journal.recordClose({
      ownerId: String(session.ownerId),
      accountId: String(session.accountId),
      ticket: position.ticket,
      symbol: session.symbol,
      side: position.side,
      volume: position.volume,
      entryPrice: plan.entryPrice,
      exitPrice: markPrice,
      exitReason: 'LOSS_GUARD',
      stopLoss: plan.stopLoss,
      takeProfit1: plan.takeProfit1,
      takeProfit2: plan.takeProfit2,
      strategyId: session.strategyId,
      ...levelHits(plan),
      highPrice: plan.highPrice ?? plan.maxFavorablePrice,
    });
    this.syncRangeTradeClose(session, { ticket: position.ticket, exitPrice: markPrice, exitReason: 'LOSS_GUARD' });
    session.managedTickets = (session.managedTickets ?? []).filter((t) => t !== position.ticket);
    session.managedTradePlans = (session.managedTradePlans ?? []).filter((p) => p.ticket !== position.ticket);
    session.reentryWatch = {
      side: position.side,
      entryPrice: exitPrice,
      symbol: session.symbol,
      stopLoss,
      takeProfit: plan.takeProfit3 ?? plan.takeProfit2,
      takeProfit1: plan.takeProfit1,
      takeProfit2: plan.takeProfit2,
      takeProfit3: plan.takeProfit3,
      source: 'loss_guard',
      lossGuard: {
        exitPrice,
        stopLoss,
        takeProfit: plan.takeProfit3 ?? plan.takeProfit2,
        exitedAt: new Date(),
        cycles: plan.lossGuardCycles ?? 0,
      },
    };
    session.lastTradeAt = new Date();
    this.appendLog(
      session,
      'CLOSE',
      `Loss guard exit ticket ${position.ticket} @ ${markPrice} (level ${exitPrice}, SL ${stopLoss}) · re-entry when back past ${exitPrice}`,
    );
    this.pushNotify.notifyOwner(String(session.ownerId), {
      title: `Loss guard · ${session.symbol} ${position.side} closed`,
      body: `Price reached ${exitPrice} before the SL ${stopLoss}. Re-entry when it is back past ${exitPrice}.`,
      kind: 'warn',
      source: 'auto-trade',
      href: '/auto-trade',
      dedupKey: `lg:auto:exit:${String(session._id)}:${position.ticket}`,
    });
    return true;
  }

  /** Flat after a loss-guard exit: end on SL/TP touch, wait, or re-enter with the session lot and original SL. */
  private async lossGuardTryReentry(session: AutoTradeDocument, ask: number, bid: number): Promise<boolean> {
    const watch = session.reentryWatch;
    const lg = watch?.lossGuard;
    const settings = this.lossGuardSettings(session);
    if (!watch || !lg || !settings.enabled) {
      session.reentryWatch = undefined;
      return false;
    }
    const mark = watch.side === 'BUY' ? bid : ask;
    const state = {
      side: watch.side,
      symbol: session.symbol,
      exitPrice: lg.exitPrice,
      stopLoss: lg.stopLoss,
      takeProfit: lg.takeProfit,
      exitedAt: lg.exitedAt,
      backSince: lg.backSince,
      reentryLevel: lg.reentryLevel,
      worstSinceExit: lg.worstSinceExit,
    };
    const aiScore = this.fusionDirections && lossGuardWantsAiScore(state, mark, settings)
      ? await this.fusionDirections.latestScore(String(session.ownerId), session.symbol)
      : null;
    const decision = lossGuardWaitDecision(state, mark, settings, new Date(), aiScore);
    if (decision.action === 'complete') {
      session.reentryWatch = undefined;
      this.appendLog(
        session,
        'INFO',
        decision.reason === 'stop_touched'
          ? `Loss guard finished: price touched the original SL ${lg.stopLoss}.`
          : 'Loss guard finished: price reached the target while flat.',
      );
      return false;
    }
    if (decision.action === 'wait') {
      const next = decision.backSince ?? undefined;
      const level = decision.reentryLevel ?? undefined;
      const worst = decision.worstSinceExit ?? undefined;
      if (
        (lg.backSince ? new Date(lg.backSince).getTime() : 0) !== (next?.getTime() ?? 0)
        || lg.reentryLevel !== level
        || lg.worstSinceExit !== worst
      ) {
        session.reentryWatch = { ...watch, lossGuard: { ...lg, backSince: next, reentryLevel: level, worstSinceExit: worst } };
        session.markModified('reentryWatch');
      }
      return false;
    }
    // AI re-entry: its own SL (aiReentrySlPoints from the fill). Otherwise the original SL.
    const stop: ReentryStop = decision.ai ? { points: settings.aiReentrySlPoints } : { price: lg.stopLoss };
    const planned = planReentryStop(session.symbol, watch.side, { bid, ask }, stop);
    if ('blocked' in planned) {
      this.logReentryBlocked(session, planned.blocked);
      return false;
    }
    const backPast = lg.reentryLevel ?? lg.exitPrice;

    const marketPrice = watch.side === 'BUY' ? ask : bid;
    const dbOnly = this.usesDbOnlyTakeProfits(session);
    // Clear first: a failed or unconfirmed order must not be retried by the next tick.
    session.reentryWatch = undefined;
    const placed = await this.placeSmcOrder(
      session,
      watch.side,
      marketPrice,
      planned.stopLoss,
      dbOnly ? undefined : watch.takeProfit,
      dbOnly,
      { logLabel: decision.ai ? 'Loss guard AI re-entry' : 'Loss guard re-entry' },
    );
    if (!placed.ok || !session.lastOrderTicket) {
      this.appendLog(session, 'ERROR', 'Loss guard re-entry was not confirmed; the loss guard stopped for this trade. Check MT5 positions.');
      return false;
    }
    const enforced = await this.enforceSessionReentryStop(session, session.lastOrderTicket, watch.side, stop, dbOnly ? undefined : watch.takeProfit);
    if (enforced.status === 'closed') return false;
    const reStopLoss = enforced.stopLoss ?? planned.stopLoss;
    const entryPrice = enforced.entryPrice ?? placed.fill ?? marketPrice;
    const cycles = lg.cycles + 1;
    const tp1 = watch.takeProfit1 ?? watch.takeProfit ?? marketPrice;
    const tp2 = watch.takeProfit2 ?? watch.takeProfit ?? tp1;
    const plan: ManagedTradePlan = {
      ...createStructuralManagedTradePlan({
        ticket: session.lastOrderTicket,
        side: watch.side,
        entryPrice,
        stopLoss: reStopLoss,
        takeProfit1: tp1,
        takeProfit2: tp2,
        takeProfit3: watch.takeProfit3 ?? watch.takeProfit ?? tp2,
      }),
      lossGuardExitPrice: lg.exitPrice,
      lossGuardStopLoss: lg.stopLoss,
      lossGuardCycles: cycles,
      lossGuardAi: decision.ai,
    };
    session.managedTradePlans = [
      ...((session.managedTradePlans ?? []) as ManagedTradePlan[]).filter((row) => row.ticket !== plan.ticket),
      plan,
    ];
    this.appendLog(
      session,
      'OPEN',
      `Loss guard ${decision.ai ? `AI (Fusion ${decision.score}) ` : ''}re-entry #${cycles} ${watch.side} ticket ${session.lastOrderTicket} · SL ${reStopLoss}`,
    );
    this.pushNotify.notifyOwner(String(session.ownerId), {
      title: `Loss guard · ${session.symbol} ${watch.side} ${decision.ai ? 'AI ' : ''}re-entry`,
      body: decision.ai
        ? `Fusion direction ${decision.score > 0 ? '+' : ''}${decision.score}: entry ${entryPrice}, SL ${reStopLoss}. Re-entry #${cycles}.`
        : `Back past ${backPast}: SL ${reStopLoss}. Re-entry #${cycles}.`,
      kind: 'success',
      source: 'auto-trade',
      href: '/auto-trade',
      dedupKey: `lg:auto:re:${String(session._id)}:${session.lastOrderTicket}`,
    });
    return true;
  }

  /** Logged once while the same reason holds: the check runs on every tick. */
  private logReentryBlocked(session: AutoTradeDocument, reason: string): void {
    // Numbers change with the spread; compare the text without them.
    const shape = (text?: string) => text?.replace(/[\d.]+/g, '#');
    if (shape(session.lastError) === shape(reason)) return;
    session.lastError = reason;
    this.appendLog(session, 'INFO', `Re-entry waiting: ${reason}`);
  }

  /** Makes sure the broker holds the re-entry SL; a trade left without any SL is closed and dropped. */
  private async enforceSessionReentryStop(
    session: AutoTradeDocument,
    ticket: number,
    side: 'BUY' | 'SELL',
    stop: ReentryStop,
    takeProfit?: number,
  ): Promise<EnforcedStop> {
    const enforced = await enforceReentryStop(this.brokerAccounts, String(session.ownerId), String(session.accountId), {
      ticket, symbol: session.symbol, side, stop, takeProfit,
    });
    const problem = reentryStopProblem(enforced);
    if (problem) {
      session.lastError = problem;
      this.appendLog(session, 'ERROR', `${problem} Ticket ${ticket}.`);
      this.pushNotify.notifyOwner(String(session.ownerId), {
        title: `${session.symbol} re-entry problem`,
        body: problem,
        kind: 'warn',
        source: 'auto-trade',
        href: '/auto-trade',
        dedupKey: `re:auto:stop:${String(session._id)}:${ticket}`,
      });
      if (enforced.status === 'closed') {
        session.managedTickets = (session.managedTickets ?? []).filter((t) => t !== ticket);
      }
    } else {
      this.appendLog(
        session,
        'INFO',
        `Re-entry ticket ${ticket}: entry ${enforced.entryPrice ?? '?'}, SL on broker ${enforced.stopLoss ?? 'not read'} (${enforced.status}).`,
      );
    }
    return enforced;
  }

  private async tryReentry(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    ask: number,
    bid: number,
    risk: ReturnType<typeof resolveAutoTradeRisk>,
  ): Promise<boolean> {
    const watch = session.reentryWatch;
    if (!watch || watch.symbol.toUpperCase() !== session.symbol.toUpperCase()) return false;
    if (watch.source === 'loss_guard') return this.lossGuardTryReentry(session, ask, bid);
    const profitReentry = watch.source === 'profit_protect';
    const emaReentry = session.strategyId === 'EMA_200_CROSS' && (watch.source === 'ema' || watch.source === undefined);
    if (!profitReentry && !emaReentry) {
      session.reentryWatch = undefined;
      return false;
    }
    if (watch.alertKey && this.isDuplicateTelegramAlert(session, watch.alertKey)) {
      session.reentryWatch = undefined;
      await this.saveSession(session);
      return false;
    }
    const touched = this.isEmaCrossEntryReady(watch.side, watch.entryPrice, ask, bid);
    if (!touched) return false;
    if (watch.stopLoss) {
      const dbOnly = this.usesDbOnlyTakeProfits(session);
      const marketPrice = watch.side === 'BUY' ? ask : bid;
      const anchored = reanchorStopsToMarket({
        symbol: session.symbol,
        side: watch.side,
        levelEntry: watch.entryPrice,
        marketPrice,
        stopLoss: watch.stopLoss,
        takeProfit: dbOnly ? undefined : watch.takeProfit,
        takeProfit1: watch.takeProfit1,
        takeProfit2: watch.takeProfit2,
        takeProfit3: watch.takeProfit3,
      });
      // Profit-protect re-entry: the SL is a distance from the fill, checked on the broker after the order.
      const reentryPoints = profitReentry ? Math.abs(watch.entryPrice - watch.stopLoss) : 0;
      const reentryStop: ReentryStop | undefined = reentryPoints > 0 ? { points: reentryPoints } : undefined;
      if (reentryStop) {
        const planned = planReentryStop(session.symbol, watch.side, { bid, ask }, reentryStop);
        if ('blocked' in planned) {
          this.logReentryBlocked(session, planned.blocked);
          return false;
        }
        anchored.stopLoss = planned.stopLoss;
      }
      const placed = await this.placeSmcOrder(
        session,
        watch.side,
        marketPrice,
        anchored.stopLoss,
        dbOnly ? undefined : (anchored.takeProfit ?? watch.takeProfit),
        dbOnly,
      );
      let reentryEntry = marketPrice;
      if (reentryStop && placed.ok && session.lastOrderTicket) {
        const enforced = await this.enforceSessionReentryStop(
          session, session.lastOrderTicket, watch.side, reentryStop, dbOnly ? undefined : (anchored.takeProfit ?? watch.takeProfit),
        );
        if (enforced.status === 'closed') {
          session.reentryWatch = undefined;
          return false;
        }
        anchored.stopLoss = enforced.stopLoss ?? anchored.stopLoss;
        reentryEntry = enforced.entryPrice ?? placed.fill ?? marketPrice;
      }
      if (placed.ok && session.lastOrderTicket && watch.takeProfit1 && watch.takeProfit2) {
        const plan = createStructuralManagedTradePlan({
          ticket: session.lastOrderTicket,
          side: watch.side,
          entryPrice: reentryEntry,
          stopLoss: anchored.stopLoss,
          takeProfit1: anchored.takeProfit1 ?? watch.takeProfit1,
          takeProfit2: anchored.takeProfit2 ?? watch.takeProfit2,
          takeProfit3: anchored.takeProfit3 ?? watch.takeProfit3 ?? watch.takeProfit ?? watch.takeProfit2,
        });
        session.managedTradePlans = [
          ...((session.managedTradePlans ?? []) as ManagedTradePlan[]).filter((row) => row.ticket !== plan.ticket),
          plan,
        ];
        await this.syncBrokerStops(
          account,
          session.lastOrderTicket,
          dbOnly
            ? { stopLoss: plan.stopLoss }
            : { stopLoss: plan.stopLoss, takeProfit: plan.takeProfit3 ?? plan.takeProfit2 },
        );
      }
      if (
        placed.ok
        && autoTradeTelegramAlerts()
        && session.telegramAlertsEnabled
        && this.telegram.isConfigured()
        && placed.ticket
        && placed.fill !== undefined
        && watch.stopLoss
        && watch.takeProfit1
        && watch.takeProfit2
      ) {
        const fillTp3 = watch.takeProfit3 ?? watch.takeProfit ?? watch.takeProfit2;
        await this.notifyTelegramOnMt5Fill(session, {
          side: watch.side,
          ticket: placed.ticket,
          fillPrice: placed.fill,
          stopLoss: anchored.stopLoss ?? watch.stopLoss,
          takeProfit1: anchored.takeProfit1 ?? watch.takeProfit1,
          takeProfit2: anchored.takeProfit2 ?? watch.takeProfit2,
          takeProfit3: anchored.takeProfit3 ?? fillTp3,
          signalAlertKey: watch.alertKey,
        });
      }
      session.reentryWatch = undefined;
      return placed.ok;
    }

    session.reentryWatch = undefined;
    return false;
  }

  private async queuePaperSignal(
    session: AutoTradeDocument,
    side: 'BUY' | 'SELL',
    entryPrice: number,
    stopLoss: number | undefined,
    takeProfit: number | undefined,
    kind: 'signal' | 'reentry',
  ): Promise<boolean> {
    if (session.strategyId !== 'AI_MOMENTUM') {
      this.appendLog(
        session,
        'INFO',
        `Live strategies (${session.strategyId ?? 'n/a'}) use MT5 orders, not paper queue (${kind}).`,
      );
      return false;
    }
    if (!(stopLoss && stopLoss > 0) || !(takeProfit && takeProfit > 0)) {
      session.lastError = 'Paper auto-trade needs a stop loss and take profit. No broker order was sent.';
      this.appendLog(session, 'ERROR', session.lastError);
      return false;
    }
    const assignment = await this.assignments.findOne({
      ownerId: session.ownerId,
      accountId: session.accountId,
      strategyKey: session.strategyId,
    }).exec();
    if (!assignment) {
      session.lastError = 'Assign this strategy to the account before auto-trade can queue a paper job.';
      this.appendLog(session, 'ERROR', session.lastError);
      return false;
    }
    const day = (session.tradesDayKey ?? 'day').replace(/[^A-Za-z0-9_-]/g, '');
    const signalId = `auto-${String(session._id)}-${day}-${session.tradesToday}-${side}-${kind}`.slice(0, 80);
    const executionId = `exec-${signalId}`.slice(0, 80);
    const job = await this.executions.submit(String(session.ownerId), String(assignment._id), {
      executionId,
      signalId,
      symbol: session.symbol,
      direction: side,
      entryPrice,
      stopLoss,
      takeProfit,
      timeframe: session.timeframe ?? 5,
    });
    this.logger.log(
      `auto_trade_paper accountId=${String(session.accountId)} executionId=${job.executionId} state=${job.state} orderSent=false`,
    );
    if (job.state !== 'filled') {
      const reason = job.riskValidation.reasons?.[0] ?? `Paper job ${job.state}.`;
      session.lastError = `${reason} No broker order was sent.`.slice(0, 240);
      this.appendLog(session, 'ERROR', session.lastError);
      return false;
    }
    session.lastPaperSignal = side;
    session.lastPaperExecutionId = job.executionId;
    session.lastTradeAt = new Date();
    session.tradesToday += 1;
    session.reentryWatch = undefined;
    session.lastError = undefined;
    this.appendLog(
      session,
      'OPEN',
      `Paper ${side} ${job.volume ?? session.volume} ${session.symbol} @ ${job.fillPrice ?? entryPrice}. No broker order was sent.`,
    );
    this.appendLog(session, 'INFO', `Executions today: ${session.tradesToday} (opens + closes)`);
    return true;
  }

  private isEmaCrossEntryReady(side: 'BUY' | 'SELL', entryPrice: number, ask: number, bid: number): boolean {
    return side === 'BUY' ? ask <= entryPrice : bid >= entryPrice;
  }

  /**
   * FVG + IFVG ends only at its SL or TP2, and the PDH/PDL 50% Sweep only at TP1 (half), TP2, its SL or the entry,
   * like their backtests: no trailing, profit protection, loss guard, money target, opposite close, pyramid or
   * re-entry, and their target is always at the broker.
   */
  private usesOwnExits(session: AutoTradeDocument): boolean {
    return (session.strategyId === FVG_IFVG_ID || session.strategyId === PD_MID_SWEEP_ID) && !capitalGrowthActive(session);
  }

  private usesDbOnlyTakeProfits(session: AutoTradeDocument): boolean {
    return !this.usesOwnExits(session) && (session.enableTargetTrailing ?? true) === true;
  }

  private async tryPyramidAdds(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    managedPositions: Array<{ ticket: number; side: 'BUY' | 'SELL'; priceOpen: number }>,
    ask: number,
    bid: number,
  ): Promise<void> {
    if (!session.enablePyramidLayers || usesGold1000Challenge(session.strategyId)) return;

    const plans = (session.managedTradePlans ?? []) as ManagedTradePlan[];
    if (!session.pyramidSetup) {
      const seed = plans.find((row) => row.takeProfit1 > 0 && row.takeProfit2 > 0);
      session.pyramidSetup = recoverPyramidSetup(managedPositions, seed);
    }
    const setup = session.pyramidSetup;
    if (!setup) return;

    const legs = managedPositions.filter((row) => row.side === setup.side);
    if (legs.length === 0) {
      session.pyramidSetup = undefined;
      return;
    }
    const maxLayers = resolvePyramidMaxLayers(session.pyramidMaxLayers);
    if (setup.layerCount >= maxLayers) return;
    const pyramidStep = resolvePyramidStepPoints(session.pyramidStepPoints);
    if (!pyramidFavorableStepReached(setup.side, setup.lastLayerEntryPrice, ask, bid, pyramidStep)) return;

    let symbolSpec;
    try {
      symbolSpec = await this.connections.symbolSpecification(
        account.platform,
        account.terminalId!,
        session.symbol,
      );
    } catch (error) {
      session.lastError = `Cannot read broker volume step for pyramid add-on: ${this.readError(error).slice(0, 180)}`;
      this.appendLog(session, 'ERROR', session.lastError);
      return;
    }
    const nextVol = pyramidVolumeForLayer(
      setup.layerCount,
      session.volume,
      symbolSpec.volumeMin,
      symbolSpec.volumeStep,
    );
    if (!(nextVol && nextVol > 0)) return;

    const marketPrice = setup.side === 'BUY' ? ask : bid;
    const stopLoss = pyramidLayerStopLoss(session.symbol, setup.side, marketPrice);
    const dbOnly = this.usesDbOnlyTakeProfits(session);
    const brokerTp = dbOnly ? undefined : setup.takeProfit3;

    const placed = await this.placeSmcOrder(
      session,
      setup.side,
      marketPrice,
      stopLoss,
      brokerTp,
      dbOnly,
      { volume: nextVol, countTrade: false, logLabel: `pyramid L${setup.layerCount + 1}` },
    );
    if (!placed.ok || !placed.ticket) return;

    const fill = placed.fill ?? marketPrice;
    const plan = createStructuralManagedTradePlan({
      ticket: placed.ticket,
      side: setup.side,
      entryPrice: fill,
      stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
    });
    session.managedTradePlans = [
      ...plans.filter((row) => row.ticket !== plan.ticket),
      plan,
    ];
    await this.syncBrokerStops(
      account,
      placed.ticket,
      dbOnly
        ? { stopLoss: plan.stopLoss }
        : { stopLoss: plan.stopLoss, takeProfit: plan.takeProfit3 ?? plan.takeProfit2 },
    );
    session.pyramidSetup = {
      ...setup,
      layerCount: setup.layerCount + 1,
      lastLayerEntryPrice: fill,
    };
    this.appendLog(
      session,
      'OPEN',
      `${setup.side} pyramid L${session.pyramidSetup.layerCount}/${maxLayers} · ${nextVol} lots @ ${fill} · SL ${stopLoss} (3 pts) · TP1–3 shared. Ticket ${placed.ticket}.`,
    );
  }

  private async placeSmcOrder(
    session: AutoTradeDocument,
    side: 'BUY' | 'SELL',
    entryPrice: number,
    stopLoss: number | undefined,
    takeProfit: number | undefined,
    slOnlyOnBroker = false,
    opts?: { volume?: number; countTrade?: boolean; logLabel?: string },
  ): Promise<{ ok: boolean; fill?: number; ticket?: number }> {
    if (!(stopLoss && stopLoss > 0) || (!slOnlyOnBroker && !(takeProfit && takeProfit > 0))) {
      session.lastError = slOnlyOnBroker
        ? 'Auto-trade needs a stop loss before an order can be sent.'
        : 'SMC Gold needs a stop and TP2 before an order can be sent.';
      this.appendLog(session, 'ERROR', session.lastError);
      return { ok: false };
    }
    // Every order of auto trade that is not a limit or a cross goes through here, also a second entry or a new layer.
    if (this.rules && !(await this.rules.allows(String(session.ownerId), 'FOREX', session.strategyId ?? 'AI_MOMENTUM'))) {
      this.noteStrategyOff(session);
      return { ok: false };
    }
    try {
      const lot = capitalGrowthActive(session)
        ? resolveCapitalGrowthOrderLot(session)
        : (opts?.volume ?? session.volume);
      const countTrade = opts?.countTrade !== false;
      const placed = await this.brokerAccounts.placeOrder(String(session.ownerId), String(session.accountId), {
        symbol: session.symbol,
        side,
        volume: lot,
        stopLoss,
        takeProfit: slOnlyOnBroker ? undefined : takeProfit,
        comment: AUTO_TRADE_ORDER_COMMENT,
      });
      session.lastPaperSignal = side;
      session.lastOrderTicket = placed.execution.order;
      if (countTrade) {
        const now = new Date();
        session.lastTradeAt = now;
        session.lastEntryAt = now;
        session.tradesToday += 1;
        if (usesGold1000Challenge(session.strategyId)) {
          session.challengeOpensToday = (session.challengeOpensToday ?? 0) + 1;
        }
      }
      session.reentryWatch = undefined;
      session.lastError = undefined;
      const fill = placed.execution.price ?? entryPrice;
      const ticket = placed.execution.order;
      session.managedTickets = appendManagedTicket(session.managedTickets ?? [], ticket);
      const tag = opts?.logLabel ? `${opts.logLabel} · ` : '';
      this.appendLog(
        session,
        'OPEN',
        slOnlyOnBroker
          ? `${tag}${side} ${lot} ${session.symbol} @ ${fill} (cross entry ${entryPrice}). SL ${stopLoss}; TP1–TP3 in session DB only. Ticket ${ticket ?? 'pending'}.`
          : `${tag}${side} ${lot} ${session.symbol} @ ${fill} (cross entry ${entryPrice}). SL ${stopLoss}, TP ${takeProfit}. Ticket ${ticket ?? 'pending'}.`,
      );
      return { ok: true, fill, ticket };
    } catch (error) {
      session.lastError = this.readError(error).slice(0, 240);
      this.appendLog(session, 'ERROR', session.lastError);
      return { ok: false };
    }
  }

  private async syncBrokerStops(
    account: BrokerAccountDocument,
    ticket: number,
    levels: { stopLoss?: number; takeProfit?: number },
  ): Promise<{ stopLoss?: number; takeProfit?: number } | null> {
    if (!account.terminalId || account.platform !== 'MT5') return null;
    if (levels.stopLoss === undefined && levels.takeProfit === undefined) return null;
    try {
      const result = await this.connections.orderModify(account.platform, account.terminalId, {
        ticket,
        stopLoss: levels.stopLoss,
        takeProfit: levels.takeProfit,
      });
      if (result.returnedCode !== TRADE_DONE_CODE && result.returnedCode !== TRADE_NO_CHANGES_CODE) {
        this.logger.warn(
          `Broker rejected SL/TP for ticket ${ticket}: ${result.returnedStringCode ?? result.returnedCode}`,
        );
        return null;
      }
      return levels;
    } catch (error) {
      if (isUnchangedStops(error)) return levels;
      this.logger.warn(
        `Could not set SL/TP for ticket ${ticket}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * PDH/PDL 50% Sweep: when the price reaches TP1 (the 50% level), close half (when the lot can be split, else
   * nothing) and move the SL to the entry. The SL move is retried on the next cycles until the broker accepts it.
   */
  private async pdMidSweepTarget1(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    position: { ticket: number; side: 'BUY' | 'SELL'; volume: number; takeProfit?: number },
    markPrice: number,
  ) {
    if (!account.terminalId) return;
    const plans = (session.managedTradePlans ?? []) as ManagedTradePlan[];
    const plan = plans.find((row) => row.ticket === position.ticket);
    if (!plan || !(plan.takeProfit1 > 0) || !(plan.entryPrice > 0)) return;
    let booked = plan.tp1Booked === true;
    let booking: Pick<ManagedTradePlan, 'bookedPrice' | 'bookedShare'> = {};
    if (!booked) {
      const reached = position.side === 'BUY' ? markPrice >= plan.takeProfit1 : markPrice <= plan.takeProfit1;
      if (!reached) return;
      const half = partialCloseVolume(position.volume, 50);
      if (half > 0) {
        try {
          await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
            ticket: position.ticket,
            volume: half,
            slippage: session.closeSlippage ?? 30,
          });
        } catch (error) {
          this.appendLog(session, 'ERROR', `TP1 half close failed ticket ${position.ticket}: ${error instanceof Error ? error.message : String(error)}`);
          return;
        }
      }
      booked = true;
      if (half > 0) booking = { bookedPrice: markPrice, bookedShare: half / position.volume };
      this.appendLog(
        session,
        'INFO',
        `Ticket ${position.ticket} · TP1 ${plan.takeProfit1} hit · ${half > 0 ? `closed ${half} of ${position.volume} lots` : `${position.volume} lots cannot be split, kept open`} · SL to entry ${plan.entryPrice}.`,
      );
    }
    // Only ever tightens: a stop already at or past the entry (trailing) is left alone.
    const protectedAlready = position.side === 'BUY' ? plan.stopLoss >= plan.entryPrice - 1e-9 : plan.stopLoss <= plan.entryPrice + 1e-9;
    const synced = protectedAlready
      ? null
      : await this.syncBrokerStops(account, position.ticket, {
        stopLoss: plan.entryPrice,
        ...(position.takeProfit && position.takeProfit > 0 ? { takeProfit: position.takeProfit } : {}),
      });
    const next: ManagedTradePlan = { ...plan, tp1Booked: booked, ...booking, ...(synced ? { stopLoss: plan.entryPrice } : {}) };
    session.managedTradePlans = plans.map((row) => (row.ticket === plan.ticket ? next : row));
    if (synced) this.syncTelegramThreadStops(session, next);
  }

  private async applyTargetTrailing(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    position: { ticket: number; side: 'BUY' | 'SELL'; priceOpen: number; stopLoss?: number; takeProfit?: number },
    markPrice: number,
    risk: ReturnType<typeof resolveAutoTradeRisk>,
  ) {
    if (!(session.enableTargetTrailing ?? true) || !account.terminalId) return;

    const dbOnlyTakeProfits = this.usesDbOnlyTakeProfits(session);
    let plans = (session.managedTradePlans ?? []) as ManagedTradePlan[];
    let plan = findManagedTradePlan(plans, position.ticket);
    const existingStructural = (session.managedTradePlans ?? []) as ManagedTradePlan[];
    const structural = existingStructural.find((row) => row.ticket === position.ticket);
    if (!plan) {
      plan = structural ?? createManagedTradePlan({
        ticket: position.ticket,
        side: position.side,
        entryPrice: position.priceOpen,
        symbol: session.symbol,
        risk,
      });
      plans = [...plans, plan];
      session.managedTradePlans = plans;
      const synced = await this.syncBrokerStops(
        account,
        position.ticket,
        dbOnlyTakeProfits
          ? { stopLoss: plan.stopLoss }
          : { stopLoss: plan.stopLoss, takeProfit: plan.takeProfit3 ?? plan.takeProfit2 },
      );
      if (synced) plan.stopsSynced = true;
    } else if (!plan.stopsSynced && !stopsAlreadyMatch(position, plan, dbOnlyTakeProfits)) {
      const synced = await this.syncBrokerStops(
        account,
        position.ticket,
        dbOnlyTakeProfits
          ? { stopLoss: plan.stopLoss }
          : { stopLoss: plan.stopLoss, takeProfit: plan.takeProfit3 ?? plan.takeProfit2 },
      );
      if (synced) {
        plan.stopsSynced = true;
        session.managedTradePlans = plans.map((row) => (row.ticket === plan!.ticket ? plan! : row));
      }
    }

    if (plan.baselineStopLoss === undefined || plan.baselineStopLoss <= 0) {
      plan.baselineStopLoss = plan.stopLoss;
    }

    const stepTrail = resolvePointStepTrailForSession(session);
    const stepTrigger = stepTrail.triggerPoints;
    const stepSl = stepTrail.stepPoints;
    const usePointStepTrail = stepTrail.usePointStep;
    const peakLockPct = resolveScalpPeakLockPct(session.trailPeakLockPct);
    const minProfitLock = stepTrail.minProfitLockPoints;
    const minProfitLockPeak = stepTrail.minProfitLockPeakPoints;
    const stepUpdate = usePointStepTrail
      ? computePointStepTrailUpdate({
          side: position.side,
          markPrice,
          plan,
          triggerPoints: stepTrigger,
          stepPoints: stepSl,
          minProfitLockPoints: minProfitLock,
          minProfitLockPeakPoints: minProfitLockPeak,
          symbol: session.symbol,
        })
      : null;
    const peakUpdate = usePointStepTrail
      ? null
      : computeLadderTrailUpdate({
          side: position.side,
          markPrice,
          plan,
          trailBufferPoints: risk.trailBufferPoints,
          symbol: session.symbol,
          peakLockPct,
          minProfitLockPoints: minProfitLock,
          minProfitLockPeakPoints: minProfitLockPeak,
        });
    const update =
      stepUpdate
        ? { nextStage: stepUpdate.nextStage, stopLoss: stepUpdate.stopLoss, message: stepUpdate.message }
        : peakUpdate;
    if (!update) return;

    try {
      const result = await this.connections.orderModify(
        account.platform,
        account.terminalId,
        dbOnlyTakeProfits
          ? { ticket: position.ticket, stopLoss: update.stopLoss }
          : {
              ticket: position.ticket,
              stopLoss: update.stopLoss,
              takeProfit: position.takeProfit ?? plan.takeProfit3 ?? plan.takeProfit2,
            },
      );
      if (result.returnedCode !== TRADE_DONE_CODE && result.returnedCode !== TRADE_NO_CHANGES_CODE) {
        this.appendLog(
          session,
          'ERROR',
          `Could not trail SL for ticket ${position.ticket} (${result.returnedStringCode ?? result.returnedCode})`,
        );
        return;
      }
      plan.trailStage = update.nextStage;
      plan.stopLoss = update.stopLoss;
      if (stepUpdate) plan.trailStepsApplied = stepUpdate.trailStepsApplied;
      session.managedTradePlans = plans.map((row) => (row.ticket === plan!.ticket ? plan! : row));
      this.syncTelegramThreadStops(session, plan);
      this.appendLog(session, 'INFO', `Ticket ${position.ticket} · ${update.message}`);
    } catch (error) {
      if (!isUnchangedStops(error)) {
        this.appendLog(
          session,
          'ERROR',
          `Trail update failed ticket ${position.ticket}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
        return;
      }
      plan.trailStage = update.nextStage;
      plan.stopLoss = update.stopLoss;
      if (stepUpdate) plan.trailStepsApplied = stepUpdate.trailStepsApplied;
      session.managedTradePlans = plans.map((row) => (row.ticket === plan!.ticket ? plan! : row));
      this.syncTelegramThreadStops(session, plan);
    }
  }

  private syncManagedTickets(
    session: AutoTradeDocument,
    openPositions: Array<{ ticket: number }>,
  ) {
    const open = new Set(openPositions.map((row) => row.ticket));
    session.managedTickets = (session.managedTickets ?? []).filter((ticket) => open.has(ticket));
  }

  private isManagedBySession(
    session: AutoTradeDocument,
    row: { ticket: number; comment?: string },
  ): boolean {
    if ((session.managedTickets ?? []).includes(row.ticket)) return true;
    if (isAutoTradeOrderComment(row.comment)) return true;
    return isManualTradeOrderComment(row.comment);
  }

  private appendLog(session: AutoTradeDocument, kind: AutoTradeLogKind, message: string) {
    if (!session.activityLog) session.activityLog = [];
    session.activityLog.unshift({
      at: new Date(),
      kind,
      message: message.slice(0, 280),
    });
    if (session.activityLog.length > MAX_ACTIVITY_LOG) {
      session.activityLog = session.activityLog.slice(0, MAX_ACTIVITY_LOG);
    }
    if (kind === 'ERROR' || kind === 'STOP') {
      const sessionId = String(session._id);
      const fingerprint = message
        .normalize('NFKC')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 96)
        .toLowerCase();
      this.pushNotify.notifyOwner(String(session.ownerId), {
        title: kind === 'ERROR' ? `Auto-trade error · ${session.symbol}` : `Auto-trade paused · ${session.symbol}`,
        body: message.slice(0, 240),
        kind: kind === 'ERROR' ? 'error' : 'warn',
        source: 'auto-trade',
        href: '/auto-trade',
        dedupKey: `auto-trade:${sessionId}:${kind}:${fingerprint}`,
      });
    }
  }

  private async findOwnedAccount(ownerId: string, accountId: string): Promise<BrokerAccountDocument> {
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts.findOne({
      _id: accountId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!account) throw new NotFoundException('Broker account not found.');
    if (account.platform !== 'MT5') {
      throw new BadRequestException('Auto-trade is available for connected MT5 accounts only.');
    }
    return account as BrokerAccountDocument;
  }

  private async resolveSessionTick(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
  ): Promise<{ bid: number; ask: number; time?: number }> {
    try {
      return await this.connections.symbolInfoTick(
        account.platform,
        account.terminalId!,
        session.symbol,
      );
    } catch (error) {
      const hasStale = session.lastBid !== undefined
        && session.lastAsk !== undefined
        && session.lastBid > 0
        && session.lastAsk > 0;
      if (
        hasStale
        && (isMetaRpcTickUnavailableError(error) || isMetaRpcHistoryNotReadyError(error))
      ) {
        this.appendLog(
          session,
          'INFO',
          'Live tick/history pending — using last bid/ask while MT5 syncs.',
        );
        return { bid: session.lastBid!, ask: session.lastAsk! };
      }
      throw error;
    }
  }

  private readError(error: unknown): string {
    const nestLike =
      error instanceof ConflictException
      || error instanceof BadRequestException
      || error instanceof ServiceUnavailableException;
    if (nestLike && typeof (error as { getResponse?: () => unknown }).getResponse === 'function') {
      const response = (error as ConflictException).getResponse();
      if (typeof response === 'string') return response;
      if (typeof response === 'object' && response && 'message' in response) {
        const message = (response as { message?: string | string[] }).message;
        return Array.isArray(message) ? message.join(' ') : message ?? (error as Error).message;
      }
    }
    return error instanceof Error ? error.message : 'Auto-trade cycle failed.';
  }

  private async loadChallengeSnapshot(session: AutoTradeDocument): Promise<ChallengeRuntimeSnapshot | null> {
    if (!usesGold1000Challenge(session.strategyId)) return null;
    const start =
      session.challengeStartDateIst?.trim() || istCalendarDate(Math.floor(Date.now() / 1000));
    if (!session.challengeStartDateIst) session.challengeStartDateIst = start;
    const todayStart = istPeriodStart('day');
    const challengeStart = new Date(`${start}T00:00:00+05:30`);
    const ownerId = String(session.ownerId);
    const accountId = String(session.accountId);
    const strategyId = session.strategyId ?? 'SMC_GOLD_CHALLENGE';
    const [realizedToday, realizedSince] = await Promise.all([
      this.journal.sumClosedUsd({
        ownerId,
        accountId,
        strategyId,
        closedSince: todayStart,
      }),
      this.journal.sumClosedUsd({
        ownerId,
        accountId,
        strategyId,
        closedSince: challengeStart,
      }),
    ]);
    return evaluateChallengeRuntime({
      tier: session.challengeTier,
      startDateIst: start,
      opensToday: session.challengeOpensToday ?? 0,
      realizedUsdToday: realizedToday,
      realizedUsdSinceStart: realizedSince,
    });
  }

  private async toPublicSessionWithLive(session: AutoTradeDocument) {
    const base = this.toPublicSession(session);
    const live = await this.livePositionSnapshot(session);
    const brokerAccount = await this.accounts.findOne({
      _id: session.accountId,
      ownerId: session.ownerId,
    }).exec();
    const challengePlan = await this.loadChallengeSnapshot(session);
    const growthEquity = brokerAccount ? resolveCapitalGrowthEquityUsd(brokerAccount) : undefined;
    const growthLot = resolveCapitalGrowthOrderLot(session, brokerAccount ?? undefined);
    const realizedPointsToday = await this.journal.sumClosedPoints({
      ownerId: String(session.ownerId),
      accountId: String(session.accountId),
      strategyId: session.strategyId,
      closedSince: istPeriodStart('day'),
    });
    return {
      ...base,
      ...live,
      realizedPointsToday,
      ...(challengePlan
        ? {
          challengePlan: {
            tier: challengePlan.tier,
            tierLabel: challengeTierLabel(challengePlan.tier),
            startBalanceUsd: challengeStartBalance(challengePlan.tier),
            startDateIst: session.challengeStartDateIst,
            dayIndex: challengePlan.dayIndex,
            dailyProfitTargetUsd: challengePlan.row.dailyProfitTargetUsd,
            targetBalanceUsd: challengePlan.row.targetBalanceUsd,
            lotSize: challengePlan.row.lotSize,
            opensToday: challengePlan.opensToday,
            maxOpensPerDay: CHALLENGE_MAX_OPENS_PER_DAY,
            realizedUsdToday: challengePlan.realizedUsdToday,
            planBalanceUsd: challengePlan.planBalanceUsd,
            complete: challengePlan.complete,
            stopLossPips: 100,
            blockReason: challengePlan.blockReason,
          },
        }
        : {}),
      ...(capitalGrowthActive(session)
        ? {
          capitalGrowthPlan: {
            minProfitUsd: session.capitalGrowthMinProfitUsd ?? 1,
            maxOpen: session.capitalGrowthMaxOpen ?? 5,
            baseLot: session.capitalGrowthBaseLot ?? 0.01,
            lotSize: growthLot,
            equityUsd: growthEquity,
          },
        }
        : {}),
    };
  }

  private async livePositionSnapshot(session: AutoTradeDocument) {
    try {
      const account = await this.accounts.findOne({
        _id: session.accountId,
        ownerId: session.ownerId,
      }).exec();
      if (!account?.terminalId || account.connectionStatus !== 'CONNECTED' || account.platform !== 'MT5') {
        return {
          openPositionCount: 0,
          openPositions: [] as Array<{ ticket: number; side: string; volume: number; profit?: number; priceOpen: number }>,
        };
      }
      const rows = await this.connections.listPositions(account.platform, account.terminalId);
      const symbol = session.symbol.trim();
      const onSymbol = rows.filter((row) => symbolsMatch(row.symbol, symbol));
      const managed = onSymbol.filter((row) => this.isManagedBySession(session, row));
      return {
        openPositionCount: managed.length,
        openPositions: managed.map((row) => ({
          ticket: row.ticket,
          side: row.side,
          volume: row.volume,
          profit: row.profit,
          priceOpen: row.priceOpen,
          symbol: row.symbol,
        })),
      };
    } catch {
      return {
        openPositionCount: 0,
        openPositions: [] as Array<{ ticket: number; side: string; volume: number; profit?: number; priceOpen: number }>,
      };
    }
  }

  private threadsFromSession(session: AutoTradeDocument): TelegramAlertThread[] {
    return ((session.telegramAlertThreads ?? []) as TelegramAlertThread[]).filter((row) => row?.key && row.messageId);
  }

  private async notifyTelegramOnMt5Fill(
    session: AutoTradeDocument,
    input: {
      side: 'BUY' | 'SELL';
      ticket: number;
      fillPrice: number;
      stopLoss: number;
      takeProfit1: number;
      takeProfit2: number;
      takeProfit3: number;
      signalAlertKey?: string;
    },
  ): Promise<void> {
    const strategyId = session.strategyId ?? 'AI_MOMENTUM';
    if (!autoTradeTelegramAlerts() || !session.telegramAlertsEnabled || !this.telegram.supportsStrategy(strategyId)) return;
    if (!this.telegram.isConfigured()) return;
    const chatId = this.telegram.resolveChatId(session.telegramChatId);
    if (!chatId) return;

    const signalKey = input.signalAlertKey?.trim() ?? '';
    const fillKey = `MT5_FILL:${input.ticket}`;
    let dedupeKey = signalKey || fillKey;
    const threads = this.threadsFromSession(session);
    if (signalKey && isGoldScalpStrategyId(strategyId) && this.goldScalpTelegramKeyUsed(session, signalKey)) {
      const prior = threads.find((row) => row.key === signalKey);
      if (prior) {
        if (!prior.ticket && input.ticket) {
          session.telegramAlertThreads = threads.map((row) =>
            row.key === signalKey ? { ...row, ticket: input.ticket } : row,
          );
          await this.saveSession(session);
        }
        return;
      }
      this.appendLog(
        session,
        'INFO',
        `Telegram skipped after MT5: Gold Scalp setup ${signalKey} already notified.`,
      );
      return;
    }
    let existing = threads.find((row) => row.key === dedupeKey);
    if (existing) {
      if (!existing.ticket && input.ticket) {
        existing.ticket = input.ticket;
        session.telegramAlertThreads = [...threads.filter((row) => !row.closed)];
        await this.saveSession(session);
      }
      return;
    }
    if (this.isDuplicateTelegramAlert(session, dedupeKey)) {
      if (signalKey && dedupeKey === signalKey && !this.isDuplicateTelegramAlert(session, fillKey)) {
        dedupeKey = fillKey;
        existing = threads.find((row) => row.key === dedupeKey);
        if (existing) return;
      } else {
        this.appendLog(
          session,
          'INFO',
          `Telegram skipped after MT5 open: duplicate key ${dedupeKey}.`,
        );
        return;
      }
    }

    const evaluation: LiveSignalEvaluation = {
      signal: input.side,
      entryPrice: input.fillPrice,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit3,
      takeProfit1: input.takeProfit1,
      takeProfit2: input.takeProfit2,
      takeProfit3: input.takeProfit3,
      alertKey: signalKey || dedupeKey,
      note: `MT5 filled · ticket ${input.ticket} @ ${input.fillPrice}`,
    };
    const sent = await this.telegram.notifySignal({
      chatId,
      strategyId,
      symbol: session.symbol,
      evaluation,
      alertOnly: false,
    });
    if (!sent) {
      const pendingThread = this.buildTelegramThreadFromEvaluation(dedupeKey, evaluation, Date.now(), input.ticket);
      this.appendTelegramRecord(session, pendingThread, strategyId, { telegramDelivered: false });
      this.appendLog(
        session,
        'INFO',
        `Telegram alert failed after MT5 open — saved to session (${dedupeKey}).`,
      );
      await this.saveSession(session);
      return;
    }
    const thread = { ...sent.thread, key: dedupeKey, ticket: input.ticket };
    session.lastTelegramAlertKey = dedupeKey;
    session.telegramAlertThreads = [...threads.filter((row) => !row.closed), thread];
    this.appendTelegramRecord(session, thread, strategyId);
    this.appendLog(session, 'INFO', `Telegram alert sent (${dedupeKey}).`);
    await this.saveSession(session);
  }

  /** Open Telegram thread / open daily-record row for this key (closed cycles allow repeat on same H4). */
  private goldScalpTelegramKeyUsed(session: AutoTradeDocument, alertKey: string): boolean {
    const key = alertKey.trim();
    if (!key) return false;
    if (
      this.recordsFromSession(session).some(
        (row) => row.key === key && row.exit === 'OPEN' && row.telegramDelivered !== false,
      )
    ) {
      return true;
    }
    return this.threadsFromSession(session).some((row) => row.key === key && !row.closed);
  }

  /** MT5: block only while a bot position is still open for this H4 setup key. */
  private maybeLogGrowthScanHeartbeat(
    session: AutoTradeDocument,
    signal: string,
    note: string | undefined,
    openCount: number,
  ): void {
    if (!capitalGrowthActive(session)) return;
    const entries = session.activityLog ?? [];
    const last = [...entries].reverse().find((row) => row.message.startsWith('Growth scan ·'));
    const elapsed = last ? Date.now() - new Date(last.at).getTime() : Number.POSITIVE_INFINITY;
    if (elapsed < 55_000) return;
    const max = session.capitalGrowthMaxOpen ?? 5;
    this.appendLog(
      session,
      'INFO',
      `Growth scan · ${signal} · open ${openCount}/${max} · ${(note ?? 'no setup').slice(0, 100)}`,
    );
  }

  private async resolveMrpcLiveM5Side(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    tick: { bid: number; ask: number },
  ): Promise<'BUY' | 'SELL' | null> {
    try {
      const m5 = await this.connections.priceHistory(account.platform, account.terminalId!, {
        symbol: session.symbol,
        timeframe: 5,
        maxBars: 120,
      });
      return resolveLiveM5TradeSide(m5, tick.bid, tick.ask);
    } catch {
      return null;
    }
  }

  private async tryCapitalGrowthLiveM5Flip(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    tick: { bid: number; ask: number },
    botOpenPositions: Array<{ ticket: number; side: string; volume: number }>,
  ): Promise<boolean> {
    if (session.strategyId !== 'XAUUSD_MRPC_SCALP') return false;
    if (!capitalGrowthAutoFlipEnabled(session)) return false;
    if (botOpenPositions.length === 0) {
      session.capitalGrowthFlipWatch = undefined;
      return false;
    }
    const liveM5 = await this.resolveMrpcLiveM5Side(session, account, tick);
    if (!liveM5) {
      session.capitalGrowthFlipWatch = undefined;
      return false;
    }
    const against = botOpenPositions.filter((row) => row.side !== liveM5);
    if (against.length === 0) {
      session.capitalGrowthFlipWatch = undefined;
      return false;
    }
    const now = Date.now();
    const watch = session.capitalGrowthFlipWatch;
    if (!watch || watch.toSide !== liveM5) {
      session.capitalGrowthFlipWatch = {
        fromSide: against[0]!.side as 'BUY' | 'SELL',
        toSide: liveM5,
        since: new Date(now),
      };
      const pending = `Growth: live M5 ${liveM5} — closing ${against.length} opposite leg(s) in ${Math.round(CAPITAL_GROWTH_AUTO_FLIP_CONFIRM_MS / 1000)}s…`;
      if (session.lastError !== pending) {
        session.lastError = pending.slice(0, 240);
        this.appendLog(session, 'INFO', pending);
      }
      return false;
    }
    const sinceMs = watch.since instanceof Date ? watch.since.getTime() : new Date(watch.since).getTime();
    if (now - sinceMs < CAPITAL_GROWTH_AUTO_FLIP_CONFIRM_MS) return false;

    let closed = 0;
    for (const position of against) {
      const markPrice = positionCloseMarkPrice(position.side as 'BUY' | 'SELL', tick);
      const plan = findManagedTradePlan((session.managedTradePlans ?? []) as ManagedTradePlan[], position.ticket);
      try {
        await this.brokerAccounts.closePosition(String(session.ownerId), String(session.accountId), {
          ticket: position.ticket,
          volume: 0,
          slippage: session.closeSlippage ?? 30,
        });
      } catch (error) {
        const msg = this.readError(error).slice(0, 160);
        this.appendLog(session, 'ERROR', `Growth flip: close ticket ${position.ticket} failed · ${msg}`);
        continue;
      }
      if (plan) {
        const hits = levelHits(plan);
        await this.journal.recordClose({
          ownerId: String(session.ownerId),
          accountId: String(session.accountId),
          ticket: position.ticket,
          symbol: session.symbol,
          side: position.side as 'BUY' | 'SELL',
          volume: session.volume,
          entryPrice: plan.entryPrice,
          exitPrice: markPrice,
          exitReason: 'OPPOSITE',
          stopLoss: plan.stopLoss,
          takeProfit1: plan.takeProfit1,
          takeProfit2: plan.takeProfit2,
          strategyId: session.strategyId,
          ...hits,
          highPrice: plan.highPrice ?? plan.maxFavorablePrice,
        });
        this.syncRangeTradeClose(session, {
          ticket: position.ticket,
          exitPrice: markPrice,
          exitReason: 'OPPOSITE',
        });
      }
      session.managedTickets = (session.managedTickets ?? []).filter((t) => t !== position.ticket);
      session.managedTradePlans = (session.managedTradePlans ?? []).filter((p) => p.ticket !== position.ticket);
      closed += 1;
    }
    session.capitalGrowthFlipWatch = undefined;
    if (closed === 0) return false;
    session.tradesToday += closed;
    session.lastTradeAt = new Date();
    session.lastEntryAt = undefined;
    const note = `Growth: closed ${closed} leg(s) vs live M5 ${liveM5} (kept same-direction opens).`;
    session.lastError = note.slice(0, 240);
    this.appendLog(session, 'CLOSE', note);
    return true;
  }

  private resolveGrowthBasketSide(
    botOpenPositions: Array<{ side: string }>,
  ): 'BUY' | 'SELL' | undefined {
    if (botOpenPositions.length === 0) return undefined;
    const side = botOpenPositions[0]!.side;
    if (side !== 'BUY' && side !== 'SELL') return undefined;
    if (botOpenPositions.some((row) => row.side !== side)) return undefined;
    return side;
  }

  private async describeMrpcRobotRejection(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    tick: { bid: number; ask: number },
    botOpenPositions: Array<{ side: string }> = [],
  ): Promise<string> {
    try {
      const m5 = await this.connections.priceHistory(account.platform, account.terminalId!, {
        symbol: session.symbol,
        timeframe: 5,
        maxBars: 120,
      });
      const cfg = readXauusdMrpcScalpConfig();
      return diagnoseMrpcRobotRejection({
        bars: m5,
        bid: tick.bid,
        ask: tick.ask,
        maxSpread: cfg.maxSpread,
        nowSec: Math.floor(Date.now() / 1000),
        basketSide: this.resolveGrowthBasketSide(botOpenPositions),
      });
    } catch (error) {
      return error instanceof Error ? error.message.slice(0, 80) : 'bars unavailable';
    }
  }

  private async tryMrpcGrowthRobotEvaluation(
    session: AutoTradeDocument,
    account: BrokerAccountDocument,
    tick: { bid: number; ask: number },
    botOpenPositions: Array<{ side: string }>,
  ): Promise<LiveSignalEvaluation | null> {
    let bars;
    try {
      bars = await loadXauusdMrpcScalpBarSet((barTf, maxBars) => this.connections.priceHistory(
        account.platform,
        account.terminalId!,
        { symbol: session.symbol, timeframe: barTf, maxBars },
      ));
    } catch (error) {
      if (!isMetaRpcHistoryNotReadyError(error)) throw error;
      const m5 = await this.connections.priceHistory(account.platform, account.terminalId!, {
        symbol: session.symbol,
        timeframe: 5,
        maxBars: 200,
      });
      const m15 = await this.connections.priceHistory(account.platform, account.terminalId!, {
        symbol: session.symbol,
        timeframe: 15,
        maxBars: 120,
      });
      const h1 = await this.connections.priceHistory(account.platform, account.terminalId!, {
        symbol: session.symbol,
        timeframe: MT5_TF.H1,
        maxBars: 120,
      });
      const pad = (list: PriceBar[], n: number) => (list.length >= n ? list : [...list]);
      bars = {
        d1: pad(m5, 30),
        h4: pad(h1, 40),
        h1,
        m15,
        m5,
        m1: pad(m5, 60),
      };
    }
    const params = mergeLiveStrategyParams(
      'XAUUSD_MRPC_SCALP',
      session,
      session.strategyParams ?? { movePercent: session.movePercent },
    );
    const newsStatus = await this.resolveXauusdScalpNewsStatus(String(session.ownerId), session);
    const openBotCount = botOpenPositions.length;
    const slotTag = `${openBotCount}:${Math.floor(Date.now() / 12_000)}`;
    return evaluateXauusdMrpcScalpRobotFlat({
      symbol: session.symbol,
      params,
      bars,
      bid: tick.bid,
      ask: tick.ask,
      newsStatus,
      slotTag,
      aggressiveFlat: openBotCount === 0,
    });
  }

  private augmentLiveEvaluationForSession(
    session: AutoTradeDocument,
    evaluation: LiveSignalEvaluation,
    openBotCount: number,
  ): LiveSignalEvaluation {
    if (session.strategyId !== 'XAUUSD_MRPC_SCALP' || !evaluation.alertKey) return evaluation;
    if (!capitalGrowthActive(session)) return evaluation;
    return { ...evaluation, alertKey: `${evaluation.alertKey}#g${openBotCount}` };
  }

  private goldScalpMt5SetupAlreadyTaken(session: AutoTradeDocument, alertKey: string): boolean {
    const key = alertKey.trim();
    if (!key) return false;
    const plans = (session.managedTradePlans ?? []) as ManagedTradePlan[];
    return plans.some((row) => row.setupKey === key);
  }

  private goldScalpSetupAlreadyTaken(session: AutoTradeDocument, alertKey: string): boolean {
    return this.goldScalpMt5SetupAlreadyTaken(session, alertKey)
      || this.goldScalpTelegramKeyUsed(session, alertKey);
  }

  private syncTelegramThreadStops(session: AutoTradeDocument, plan: ManagedTradePlan) {
    const threads = this.threadsFromSession(session);
    const key = plan.setupKey?.trim();
    let touched = false;
    const next = threads.map((row) => {
      if (row.closed) return row;
      const match = (plan.ticket !== undefined && row.ticket === plan.ticket)
        || (key && row.key === key);
      if (!match || Math.abs(row.stopLoss - plan.stopLoss) < 1e-9) return row;
      touched = true;
      return { ...row, stopLoss: plan.stopLoss };
    });
    if (touched) session.telegramAlertThreads = next;
  }

  /** Same strategy + same side still open (TP3/SL not final). Opposite side may still alert. */
  private telegramStrategyHasOpenEntry(
    session: AutoTradeDocument,
    strategyId: StrategyId,
    side: 'BUY' | 'SELL',
  ): boolean {
    if (
      this.recordsFromSession(session).some(
        (row) =>
          row.strategyId === strategyId
          && row.side === side
          && row.exit === 'OPEN'
          && !row.tp3Hit
          && !row.slHit,
      )
    ) {
      return true;
    }
    const prefix = `${strategyId}:`;
    return this.threadsFromSession(session).some(
      (row) =>
        !row.closed
        && row.side === side
        && (row.key.startsWith(prefix) || row.key === strategyId),
    );
  }

  /** One Telegram parent message per setup key (e.g. GOLD_SCALP:H4 bar time), not per ticket. */
  private isDuplicateTelegramAlert(session: AutoTradeDocument, dedupeKey: string): boolean {
    const key = dedupeKey.trim();
    if (!key) return false;
    if (
      key.startsWith('GOLD_SCALP:')
      || key.startsWith('GOLD_SCALP_2H4:')
      || key.startsWith('GOLD_SCALP_SWEEP:')
      || key.startsWith('GOLD_SCALP_H1:')
      || key.startsWith('GOLD_SCALP_M5:')
      || key.includes(':forming:')
    ) {
      return this.goldScalpTelegramKeyUsed(session, key);
    }
    const threads = this.threadsFromSession(session);
    return threads.some((row) => row.key === key && !row.closed);
  }

  private markTelegramThreadsClosedForTickets(session: AutoTradeDocument, tickets: Iterable<number>) {
    const closed = new Set(tickets);
    if (closed.size === 0) return;
    const threads = this.threadsFromSession(session);
    let touched = false;
    const next = threads.map((row) => {
      if (row.ticket === undefined || !closed.has(row.ticket) || row.closed) return row;
      touched = true;
      return { ...row, closed: true };
    });
    if (touched) session.telegramAlertThreads = next;
  }

  private async syncTelegramAlerts(
    session: AutoTradeDocument,
    evaluation: LiveSignalEvaluation,
    alertStrategyId: StrategyId = session.strategyId ?? 'AI_MOMENTUM',
    paramsOverride?: StrategyParams,
  ) {
    const strategyId = alertStrategyId;
    if (!this.telegram.supportsStrategy(strategyId)) return;
    const chatId = this.telegram.resolveChatId(session.telegramChatId);
    if (!chatId) {
      this.appendLog(session, 'INFO', 'Telegram skipped: chat ID not set on server or session.');
      return;
    }
    if (evaluation.signal !== 'BUY' && evaluation.signal !== 'SELL') return;
    const edgeAt = session.lastSignalAt?.getTime() ?? Date.now();
    const key =
      evaluation.alertKey?.trim()
      || `${strategyId}:${evaluation.signal}:${edgeAt}`;
    if (isGoldScalpStrategyId(strategyId) && evaluation.alertKey?.trim()) {
      if (this.goldScalpSetupAlreadyTaken(session, evaluation.alertKey)) {
        this.appendLog(
          session,
          'INFO',
          `Telegram skipped: Gold Scalp setup ${evaluation.alertKey} — alert thread still open on this H4.`,
        );
        return;
      }
    }
    if (this.isDuplicateTelegramAlert(session, key)) return;
    if (this.telegramStrategyHasOpenEntry(session, strategyId, evaluation.signal)) {
      this.appendLog(
        session,
        'INFO',
        `Telegram skipped (${strategyId}): open ${evaluation.signal} alert — next after TP3/SL (opposite direction may still alert).`,
      );
      return;
    }
    const threads = this.threadsFromSession(session);
    const liveParams = mergeLiveStrategyParams(
      strategyId,
      session,
      paramsOverride
        ?? (strategyId === (session.strategyId ?? 'AI_MOMENTUM')
          ? session.strategyParams
          : undefined),
    );
    const risk = resolveAutoTradeRisk({
      strategyParams: liveParams,
      stopLossPoints: session.stopLossPoints,
      takeProfitPoints: session.takeProfitPoints,
      takeProfit2Points: session.takeProfit2Points,
      takeProfit3Points: session.takeProfit3Points,
      trailBufferPoints: session.trailBufferPoints,
    });
    const levelEntry = evaluation.entryPrice
      ?? (evaluation.signal === 'BUY' ? session.lastAsk : session.lastBid);
    if (levelEntry === undefined || !(levelEntry > 0)) {
      this.appendLog(session, 'INFO', 'Telegram skipped: no live price for entry.');
      return;
    }
    const marketPrice = evaluation.signal === 'BUY'
      ? (session.lastAsk ?? levelEntry)
      : (session.lastBid ?? levelEntry);
    const merged = mergeSessionTradeLevels({
      symbol: session.symbol,
      side: evaluation.signal,
      entryPrice: levelEntry,
      risk,
      catalogFallback: liveParams,
      strategyLevels: {
        stopLoss: evaluation.stopLoss,
        takeProfit1: evaluation.takeProfit1,
        takeProfit2: evaluation.takeProfit2,
        takeProfit3: evaluation.takeProfit3 ?? evaluation.takeProfit,
      },
    });
    const anchored = reanchorStopsToMarket({
      symbol: session.symbol,
      side: evaluation.signal,
      levelEntry,
      marketPrice,
      stopLoss: merged.stopLoss,
      takeProfit: merged.takeProfit3,
      takeProfit1: merged.takeProfit1,
      takeProfit2: merged.takeProfit2,
      takeProfit3: merged.takeProfit3,
    });
    const alertEvaluation: LiveSignalEvaluation = {
      ...evaluation,
      alertKey: key,
      entryPrice: marketPrice,
      stopLoss: anchored.stopLoss,
      takeProfit: anchored.takeProfit3 ?? anchored.takeProfit ?? merged.takeProfit3,
      takeProfit1: anchored.takeProfit1 ?? merged.takeProfit1,
      takeProfit2: anchored.takeProfit2 ?? merged.takeProfit2,
      takeProfit3: anchored.takeProfit3 ?? merged.takeProfit3,
    };
    if (
      alertEvaluation.stopLoss === undefined
      || (!alertEvaluation.takeProfit1 && !alertEvaluation.takeProfit)
    ) {
      this.appendLog(
        session,
        'INFO',
        `Telegram skipped (${strategyId}): missing SL/TP after merge (key ${key}).`,
      );
      return;
    }
    const sent = await this.telegram.notifySignal({
      chatId,
      strategyId,
      symbol: session.symbol,
      evaluation: alertEvaluation,
      alertOnly: !session.enabled && Boolean(session.telegramAlertsEnabled),
    });
    if (!sent) {
      const pendingThread = this.buildTelegramThreadFromEvaluation(key, alertEvaluation, Date.now());
      this.appendTelegramRecord(session, pendingThread, strategyId, { telegramDelivered: false });
      this.appendLog(
        session,
        'INFO',
        `Telegram signal alert failed (${strategyId}) — saved to session DB (${key}). Check bot/network; will retry send while setup is open.`,
      );
      await this.saveSession(session);
      return;
    }
    const thread = { ...sent.thread, key };
    session.lastTelegramAlertKey = key;
    const openThreads = threads.filter((row) => !row.closed);
    session.telegramAlertThreads = [...openThreads, thread];
    this.appendTelegramRecord(session, thread, strategyId);
    this.appendLog(
      session,
      'INFO',
      `Telegram alert sent · ${strategyId} · ${alertEvaluation.signal} · ${session.symbol} @ ${alertEvaluation.entryPrice?.toFixed(2)} · ${istTimeLabel(sent.thread.openedAt ?? Date.now())} IST · group …${chatId.slice(-6)} · msg #${sent.thread.messageId} · ${key}`,
    );
    await this.saveSession(session);
  }

  private async pollTelegramTargetReplies(session: AutoTradeDocument, bid: number, ask: number) {
    if (!isFxSpotSessionOpen()) return;
    const chatId = this.telegram.resolveChatId(session.telegramChatId);
    if (!chatId) return;
    const threads = this.threadsFromSession(session);
    let changed = false;
    const next: TelegramAlertThread[] = [];
    const hitGraceMs = 120_000;
    for (const thread of threads) {
      if (thread.closed) {
        next.push(thread);
        continue;
      }
      if (!thread.messageId) {
        next.push(thread);
        continue;
      }
      if (thread.openedAt && Date.now() - thread.openedAt < hitGraceMs) {
        next.push(thread);
        continue;
      }
      const hits = this.telegram.evaluateThreadHits(thread, bid, ask);
      const order: Array<'TP1' | 'TP2' | 'TP3' | 'SL'> = ['TP1', 'TP2', 'TP3', 'SL'];
      let current = thread;
      for (const kind of order) {
        if (!hits.includes(kind)) continue;
        const price =
          kind === 'SL' ? current.stopLoss : kind === 'TP1' ? current.tp1 : kind === 'TP2' ? current.tp2 : current.tp3;
        await this.telegram.notifyTargetHit(chatId, current, `${kind} HIT`, price, session.symbol);
        current = this.telegram.markThreadNotified(current, kind);
        this.updateTelegramRecord(session, current.key, kind, price);
        changed = true;
        this.appendLog(session, 'INFO', `Telegram ${kind} HIT · ${current.key} · reply sent`);
      }
      next.push(current);
    }
    if (changed) {
      session.telegramAlertThreads = next.slice(-30);
      await this.saveSession(session);
    }
  }

  private recordsFromSession(session: AutoTradeDocument): TelegramAlertRecord[] {
    return ((session.telegramAlertRecords ?? []) as TelegramAlertRecord[]).filter((row) => row?.key);
  }

  private telegramAlertCountsToday(session: AutoTradeDocument): Map<string, number> {
    const dayKey = istCalendarDate(Math.floor(Date.now() / 1000));
    const counts = new Map<string, number>();
    for (const row of this.recordsFromSession(session)) {
      if (row.dayKey !== dayKey) continue;
      counts.set(row.strategyId, (counts.get(row.strategyId) ?? 0) + 1);
    }
    return counts;
  }

  private buildTelegramThreadFromEvaluation(
    key: string,
    evaluation: LiveSignalEvaluation,
    openedAt: number,
    ticket?: number,
  ): TelegramAlertThread {
    if (evaluation.signal !== 'BUY' && evaluation.signal !== 'SELL') {
      throw new Error('buildTelegramThreadFromEvaluation: signal side required');
    }
    const entry = evaluation.entryPrice ?? 0;
    const tp3 = evaluation.takeProfit3 ?? evaluation.takeProfit ?? evaluation.takeProfit2 ?? entry;
    const tp2 = evaluation.takeProfit2 ?? evaluation.takeProfit ?? tp3;
    const tp1 = evaluation.takeProfit1 ?? tp2;
    return {
      key,
      messageId: 0,
      side: evaluation.signal,
      entry,
      stopLoss: evaluation.stopLoss ?? entry,
      tp1,
      tp2,
      tp3,
      ticket,
      tp1Notified: false,
      tp2Notified: false,
      tp3Notified: false,
      slNotified: false,
      closed: false,
      openedAt,
    };
  }

  private appendTelegramRecord(
    session: AutoTradeDocument,
    thread: TelegramAlertThread,
    strategyId: StrategyId,
    options?: { telegramDelivered?: boolean },
  ) {
    const openedAt = thread.openedAt ?? Date.now();
    const dayKey = istCalendarDate(Math.floor(openedAt / 1000));
    const records = this.recordsFromSession(session);
    const existingIdx = records.findIndex((row) => row.key === thread.key);
    const delivered = options?.telegramDelivered ?? thread.messageId > 0;
    if (existingIdx >= 0) {
      const prev = records[existingIdx];
      if (prev.telegramDelivered === false && delivered && thread.messageId > 0) {
        records[existingIdx] = {
          ...prev,
          messageId: thread.messageId,
          telegramDelivered: true,
        };
        session.telegramAlertRecords = records;
      }
      return;
    }
    records.push(
      createTelegramAlertRecord({
        dayKey,
        key: thread.key,
        strategyId,
        symbol: session.symbol,
        side: thread.side,
        entry: thread.entry,
        stopLoss: thread.stopLoss,
        tp1: thread.tp1,
        tp2: thread.tp2,
        tp3: thread.tp3,
        openedAt,
        messageId: thread.messageId > 0 ? thread.messageId : undefined,
        telegramDelivered: delivered,
      }),
    );
    session.telegramAlertRecords = records.slice(-400);
  }

  private updateTelegramRecord(
    session: AutoTradeDocument,
    key: string,
    kind: 'TP1' | 'TP2' | 'TP3' | 'SL',
    price: number,
  ) {
    const records = this.recordsFromSession(session);
    const index = records.findIndex((row) => row.key === key);
    if (index < 0) return;
    records[index] = applyTelegramHit(records[index], kind, price);
    session.telegramAlertRecords = records;
  }

  private toPublicSession(session: AutoTradeDocument) {
    const risk = resolveAutoTradeRisk({
      strategyParams: session.strategyParams,
      stopLossPoints: session.stopLossPoints,
      takeProfitPoints: session.takeProfitPoints,
      takeProfit2Points: session.takeProfit2Points,
      takeProfit3Points: session.takeProfit3Points,
      trailBufferPoints: session.trailBufferPoints,
    });
    const telegramAlertCountsToday = this.telegramAlertCountsToday(session);
    const telegramAlertsToday = summarizeTelegramAlertsToday(this.recordsFromSession(session));
    return {
      id: session.id,
      accountId: String(session.accountId),
      enabled: session.enabled,
      symbol: session.symbol,
      volume: session.volume,
      movePercent: session.movePercent,
      strategyId: session.strategyId,
      telegramStrategyId: session.strategyId,
      telegramAlertsSentToday: telegramAlertCountsToday.get(session.strategyId) ?? 0,
      telegramAlertsToday,
      telegramWatchStrategies: this.normalizedWatches(session).map((row) => ({
        ...row,
        alertsSentToday: telegramAlertCountsToday.get(row.strategyId) ?? 0,
        alertsToday: telegramAlertsToday.filter((alert) => alert.strategyId === row.strategyId),
      })),
      strategyParams: session.strategyParams ?? {},
      timeframe: session.timeframe ?? 5,
      telegramTimeframe: session.telegramTimeframe ?? session.timeframe ?? 5,
      referenceAsk: session.referenceAsk,
      lastBid: session.lastBid,
      lastAsk: session.lastAsk,
      lastSignal: session.lastSignal,
      lastSignalAt: session.lastSignalAt,
      lastTradeAt: session.lastTradeAt,
      lastOrderTicket: session.lastOrderTicket,
      tradesToday: session.tradesToday,
      executionsToday: session.tradesToday,
      lastError: session.lastError,
      lastRunAt: session.lastRunAt,
      stopLossPoints: risk.stopLossPoints,
      takeProfitPoints: risk.takeProfitPoints,
      takeProfit2Points: risk.takeProfit2Points,
      takeProfit3Points: risk.takeProfit3Points,
      trailBufferPoints: risk.trailBufferPoints,
      enableTargetTrailing: session.enableTargetTrailing ?? true,
      trailPeakLockPct: session.trailPeakLockPct ?? resolveScalpPeakLockPct(),
      trailStepTriggerPoints: session.trailStepTriggerPoints ?? 0,
      trailStepSlPoints: session.trailStepSlPoints ?? 0,
      trailMinProfitLockPoints: session.trailMinProfitLockPoints ?? 0,
      trailMinProfitLockPeakPoints: session.trailMinProfitLockPeakPoints ?? 0,
      enablePyramidLayers: session.enablePyramidLayers ?? false,
      pyramidMaxLayers: resolvePyramidMaxLayers(session.pyramidMaxLayers),
      pyramidStepPoints: resolvePyramidStepPoints(session.pyramidStepPoints),
      pyramidSetup: session.pyramidSetup,
      takeProfitMoney: session.takeProfitMoney ?? 0,
      enableCapitalGrowthMode: session.enableCapitalGrowthMode ?? false,
      capitalGrowthMinProfitUsd: session.capitalGrowthMinProfitUsd ?? 1,
      capitalGrowthMaxOpen: session.capitalGrowthMaxOpen ?? 5,
      capitalGrowthBaseLot: session.capitalGrowthBaseLot ?? 0.01,
      capitalGrowthEquityLotTiers: session.capitalGrowthEquityLotTiers ?? false,
      capitalGrowthContinuousEntry: session.capitalGrowthContinuousEntry ?? true,
      capitalGrowthAutoFlip: session.capitalGrowthAutoFlip ?? true,
      exitMode: sharedExitMode(session.exitMode),
      enableProfitProtect: session.enableProfitProtect ?? false,
      profitProtectMinPoints: session.profitProtectMinPoints ?? 0,
      profitProtectMinRiskPct: session.profitProtectMinRiskPct ?? 50,
      profitProtectRetracePct: session.profitProtectRetracePct ?? 50,
      profitProtectBookPct: session.profitProtectBookPct ?? 50,
      profitProtectFullCloseRetracePct: session.profitProtectFullCloseRetracePct ?? 0,
      profitProtectReEntryEnabled: session.profitProtectReEntryEnabled ?? false,
      profitProtectReEntrySlPoints: session.profitProtectReEntrySlPoints ?? 10,
      profitProtectMaxCycles: session.profitProtectMaxCycles ?? 0,
      lossGuardEnabled: session.lossGuardEnabled ?? false,
      lossGuardBufferPips: session.lossGuardBufferPips ?? 30,
      lossGuardBufferMode: session.lossGuardBufferMode === 'usd' ? 'usd' : 'pips',
      lossGuardBufferUsd: session.lossGuardBufferUsd ?? 1,
      lossGuardReEntryDelaySec: session.lossGuardReEntryDelaySec ?? 10,
      lossGuardAiReentry: session.lossGuardAiReentry ?? false,
      lossGuardAiSlPoints: session.lossGuardAiSlPoints ?? 5,
      lossGuardAiMinScore: session.lossGuardAiMinScore ?? 5,
      closeOnOppositeSignal: session.closeOnOppositeSignal ?? false,
      closeSlippage: session.closeSlippage ?? 30,
      telegramAlertsEnabled: session.telegramAlertsEnabled ?? false,
      telegramChatId: session.telegramChatId,
      telegramDefaultChatId: this.telegram.defaultChatId() || undefined,
      telegramDeliveryChatId: this.telegram.resolveChatId(session.telegramChatId) || undefined,
      telegramConfigured: this.telegram.isConfigured(),
      maxTradesPerDay: undefined,
      activityLog: (session.activityLog ?? []).map((entry) => ({
        at: entry.at,
        kind: entry.kind,
        message: entry.message,
      })),
      challengeTier: session.challengeTier ?? '100_1000',
      challengeStartDateIst: session.challengeStartDateIst,
      ...(session.ichimoku?.trade ? {
        ichimokuTrade: (({ ticket, symbol, side, volume, entry, stopLoss, closed }) => ({ ticket, symbol, side, volume, entry, stopLoss, closed }))(session.ichimoku.trade),
      } : {}),
      updatedAt: session.get('updatedAt'),
    };
  }
}
