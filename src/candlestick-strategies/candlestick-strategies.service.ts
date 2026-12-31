import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { StrategyAccessService } from '../access/strategy-access.service';
import { CANDLESTICK_AUTO_TRADE_COMMENT } from '../auto-trade/auto-trade-order.constants';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import {
  BacktestProfitProtection,
  validateBacktestProtectionSettings,
} from '../strategies/profit-protection-backtest';
import { barTimeToUtc } from '../strategies/bar-time.util';
import { PublicMarketBarsService } from '../strategies/public-market-bars.service';
import { MetaRpcTerminalNotFoundError } from '../brokers/metarpc.types';
import { PriceBar } from '../strategies/strategy.types';
import { type CandleSeries, isGold, REALISTIC_GOLD_SPREAD } from '../strategies/realistic-exit';
import { istCalendarDate } from '../strategies/strategy-ist-calendar.util';
import { runCandlestickStrategyBacktest, summarizeBacktest } from './candlestick-backtest.engine';
import { candlestickRealistic } from './candlestick-realistic';
import { usdInrRate } from '../usd-inr/usd-inr';
import {
  CANDLESTICK_STRATEGY_CATALOG,
  candlestickStrategyMeta,
  defaultCandlestickStrategyConfig,
} from './candlestick-strategy.catalog';
import {
  CandlestickStrategyConfig,
  CandlestickStrategyId,
  isCandlestickStrategyId,
  timeframeToMinutes,
} from './candlestick-strategy.types';
import { CandlestickDailyReportService } from './candlestick-daily-report.service';
import { CandlestickTelegramAlertService } from './candlestick-telegram-alert.service';
import { DynamicTakeProfitService } from './core/dynamic-take-profit.service';
import { PipCalculationService } from './core/pip-calculation.service';
import { RiskRewardCalculationService } from './core/risk-reward.service';
import { SwingDetectionService } from './core/swing-detection.service';
import { TimeframeBasedSlService } from './core/timeframe-sl.service';
import { UpsertCandlestickConfigDto, CandlestickBacktestDto } from './dto/candlestick-strategies.dto';
import { SignalGenerationEngine } from './engines/signal-generation.engine';
import { CandlestickSignalRecord } from './schemas/candlestick-signal.schema';
import { CandlestickStrategyConfigRecord } from './schemas/candlestick-strategy-config.schema';
import { StrategyPerformanceRecord } from './schemas/strategy-performance.schema';
import { StrategyDailyReportRecord } from './schemas/strategy-daily-report.schema';

/** Candles loaded before the first chosen day, for patterns and swings. */
const WARMUP_BARS = 300;

type IstRange = { fromSec: number; toSec: number };

function istRange(from: string, to: string): IstRange {
  const fromSec = Date.parse(`${from}T00:00:00+05:30`) / 1000;
  const toSec = Date.parse(`${to}T23:59:59+05:30`) / 1000;
  if (!Number.isFinite(fromSec) || !Number.isFinite(toSec) || toSec < fromSec) throw new BadRequestException('The date range is invalid.');
  return { fromSec, toSec };
}

@Injectable()
export class CandlestickStrategiesService {
  private readonly logger = new Logger(CandlestickStrategiesService.name);
  private readonly engine: SignalGenerationEngine;

  constructor(
    @InjectModel(CandlestickStrategyConfigRecord.name) private readonly configs: Model<CandlestickStrategyConfigRecord>,
    @InjectModel(CandlestickSignalRecord.name) private readonly signals: Model<CandlestickSignalRecord>,
    @InjectModel(StrategyPerformanceRecord.name) private readonly performance: Model<StrategyPerformanceRecord>,
    @InjectModel(StrategyDailyReportRecord.name) private readonly dailyReports: Model<StrategyDailyReportRecord>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
    private readonly pip: PipCalculationService,
    private readonly sl: TimeframeBasedSlService,
    private readonly tp: DynamicTakeProfitService,
    private readonly rr: RiskRewardCalculationService,
    private readonly swings: SwingDetectionService,
    private readonly telegram: CandlestickTelegramAlertService,
    private readonly dailyReport: CandlestickDailyReportService,
    private readonly brokerAccounts: BrokerAccountService,
    private readonly publicBars: PublicMarketBarsService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {
    this.engine = new SignalGenerationEngine(this.pip, this.sl, this.tp, this.rr);
  }

  listStrategies() {
    return CANDLESTICK_STRATEGY_CATALOG;
  }

  async getStrategy(ownerId: string, strategyId: CandlestickStrategyId) {
    const config = await this.getConfig(ownerId, strategyId);
    const perf = await this.performance.findOne({
      ownerId: new Types.ObjectId(ownerId),
      strategyId,
    }).lean();
    const lastSignal = await this.signals
      .findOne({ ownerId: new Types.ObjectId(ownerId), strategyId })
      .sort({ signalTime: -1 })
      .lean();
    const active = await this.signals
      .findOne({
        ownerId: new Types.ObjectId(ownerId),
        strategyId,
        status: { $in: ['WAITING_FOR_ENTRY', 'ENTRY_TRIGGERED', 'CONFIRMED'] },
      })
      .sort({ signalTime: -1 })
      .lean();
    return {
      ...candlestickStrategyMeta(strategyId),
      config,
      performance: perf ?? { totalSignals: 0, totalTrades: 0, wins: 0, losses: 0 },
      lastSignal,
      activeSignal: active,
    };
  }

  async getConfig(ownerId: string, strategyId: CandlestickStrategyId): Promise<CandlestickStrategyConfig> {
    const row = await this.configs.findOne({
      ownerId: new Types.ObjectId(ownerId),
      strategyId,
    }).lean();
    if (!row) return defaultCandlestickStrategyConfig(strategyId);
    return this.mapConfigRow(row);
  }

  async upsertConfig(ownerId: string, strategyId: CandlestickStrategyId, input: UpsertCandlestickConfigDto) {
    const base = defaultCandlestickStrategyConfig(strategyId);
    const ownerOid = new Types.ObjectId(ownerId);
    const existing = await this.configs.findOne({ ownerId: ownerOid, strategyId }).lean().exec();
    const prev = existing ? this.mapConfigRow(existing as CandlestickStrategyConfigRecord) : base;
    if (input.enabled && !prev.enabled) await this.rules?.assertStrategy(ownerId, 'FOREX', strategyId);
    await this.rules?.assertChat(ownerId, input.telegramChatId, prev.telegramChatId);
    const payload = {
      ownerId: ownerOid,
      strategyId,
      enabled: input.enabled ?? prev.enabled,
      symbol: (input.symbol ?? prev.symbol).trim().toUpperCase(),
      timeframe: input.timeframe ?? prev.timeframe,
      broker: input.broker !== undefined ? input.broker : prev.broker,
      entryMode: input.entryMode ?? prev.entryMode,
      pipSizeOverride: input.pipSizeOverride !== undefined ? input.pipSizeOverride : prev.pipSizeOverride,
      swingLeftBars: input.swingLeftBars ?? prev.swingLeftBars,
      swingRightBars: input.swingRightBars ?? prev.swingRightBars,
      minimumRiskReward: input.minimumRiskReward ?? prev.minimumRiskReward,
      telegramChatId: input.telegramChatId !== undefined ? input.telegramChatId : prev.telegramChatId,
      notificationsEnabled: input.notificationsEnabled ?? prev.notificationsEnabled,
      accountId: input.accountId !== undefined ? input.accountId : prev.accountId,
      mt5AutoTradeEnabled: input.mt5AutoTradeEnabled ?? prev.mt5AutoTradeEnabled,
      mt5Volume: input.mt5Volume ?? prev.mt5Volume,
    };
    const row = await this.configs.findOneAndUpdate(
      { ownerId: payload.ownerId, strategyId },
      { $set: payload },
      { upsert: true, returnDocument: 'after' },
    ).exec();
    return this.mapConfigRow(row!);
  }

  async listSignals(ownerId: string, strategyId: CandlestickStrategyId, limit = 50) {
    return this.signals
      .find({ ownerId: new Types.ObjectId(ownerId), strategyId })
      .sort({ signalTime: -1 })
      .limit(limit)
      .lean();
  }

  async getPerformance(ownerId: string, strategyId: CandlestickStrategyId) {
    return this.performance.findOne({ ownerId: new Types.ObjectId(ownerId), strategyId }).lean();
  }

  async getDailyReport(ownerId: string, strategyId: CandlestickStrategyId, day?: string) {
    const metrics = await this.dailyReport.buildStrategyMetrics(ownerId, strategyId, day);
    return { metrics, formatted: this.dailyReport.formatIndividualReport(metrics) };
  }

  async getCombinedPerformance(ownerId: string) {
    const rows = await this.performance.find({ ownerId: new Types.ObjectId(ownerId) }).lean();
    return {
      strategies: rows,
      combined: rows.reduce(
        (acc, r) => ({
          totalSignals: acc.totalSignals + (r.totalSignals ?? 0),
          totalTrades: acc.totalTrades + (r.totalTrades ?? 0),
          wins: acc.wins + (r.wins ?? 0),
          losses: acc.losses + (r.losses ?? 0),
          netPnlPoints: acc.netPnlPoints + (r.netPnlPoints ?? 0),
        }),
        { totalSignals: 0, totalTrades: 0, wins: 0, losses: 0, netPnlPoints: 0 },
      ),
    };
  }

  async getCombinedDailyReport(ownerId: string, day?: string) {
    return this.dailyReport.buildCombinedMetrics(ownerId, day);
  }

  async runBacktest(ownerId: string, strategyId: CandlestickStrategyId, input: CandlestickBacktestDto) {
    const config = await this.getConfig(ownerId, strategyId);
    const symbol = (input.symbol ?? config.symbol).trim().toUpperCase();
    const tf = input.timeframe ?? config.timeframe;
    const maxBars = Math.min(Math.max(input.maxBars ?? 5000, 500), 30_000);
    const minutes = timeframeToMinutes(tf);
    const range = input.fromDate && input.toDate ? istRange(input.fromDate, input.toDate) : undefined;
    const { bars, free, brokerSpread } = await this.backtestBars(ownerId, input.accountId, symbol, minutes, maxBars, range);
    if (!range && bars.length < 100) throw new BadRequestException('Insufficient historical bars for backtest.');
    if (bars.length < 3) throw new BadRequestException('There are no candles for these dates and this timeframe. Choose newer dates or a larger timeframe.');
    const spread = input.spread ?? 0;
    const protection = input.profitProtection as BacktestProfitProtection | undefined;
    validateBacktestProtectionSettings(protection, symbol);
    const lots = input.lots ?? 0.01;
    const toSec = bars.length ? bars[bars.length - 1].time : Infinity;
    const result = runCandlestickStrategyBacktest(
      strategyId,
      symbol,
      bars,
      { ...config, timeframe: tf },
      spread,
      { lots, profitProtection: protection, toSec, maxStopLossPoints: input.maxStopLossPoints, slTrail: input.slTrail },
    );
    const toUtc = barTimeToUtc(bars);
    const trades = range
      ? result.trades.filter(({ entryTime }) => { const time = toUtc(entryTime); return time >= range.fromSec && time <= range.toSec; })
      : result.trades;
    const first = toUtc(bars[0].time);
    const finer = protection ? [] : await this.finerCandles(ownerId, input.accountId, symbol, minutes, trades);
    const day = (seconds: number) => istCalendarDate(seconds);
    const cost = spread > 0 ? 0 : isGold(symbol) ? REALISTIC_GOLD_SPREAD : brokerSpread ?? 0;
    return {
      ...result,
      report: range ? summarizeBacktest(trades) : result.report,
      ...(protection ? {} : {
        realistic: candlestickRealistic(symbol, trades, bars, finer, { periodSec: minutes * 60, spread: cost, lots, slTrail: input.slTrail }),
        realisticNote: `Same entries as the backtest, followed on smaller candles where there are any; ${spread > 0 || cost > 0 ? `a spread of ${Number((spread || cost).toFixed(5))} is paid on every trade` : 'no spread is known for this symbol'}. For days without M1 candles it is a rougher estimate.`,
      }),
      symbol,
      usdInr: await usdInrRate(),
      barsUsed: bars.length,
      fromDate: input.fromDate ?? day(first),
      toDate: input.toDate ?? day(toUtc(bars[bars.length - 1].time)),
      ...(range && first > range.fromSec + 3 * 86_400
        ? { dataWarning: `${tf} candles start only on ${day(first)}. There are no trades before that in this result.` } : {}),
      dataSource: free ? `Free data (Yahoo${/^(XAUUSD|GOLD)/.test(symbol) ? ' gold futures, not XAUUSD spot' : ''})` : 'MT5',
      trades: trades.map((trade) => ({
        ...trade,
        entryTime: toUtc(trade.entryTime),
        ...(trade.exitTime === undefined ? {} : { exitTime: toUtc(trade.exitTime) }),
      })),
    };
  }

  async scanOwnerStrategies(ownerId: string): Promise<void> {
    const rows = await this.configs.find({ ownerId: new Types.ObjectId(ownerId), enabled: true }).exec();
    for (const row of rows) {
      try {
        await this.runStrategyScan(ownerId, row);
      } catch (err) {
        this.logger.error(`Strategy ${row.strategyId} failed for owner ${ownerId}: ${String(err)}`);
      }
    }
  }

  async runAllEnabledScans(): Promise<void> {
    const owners = await this.configs.distinct('ownerId', { enabled: true }).exec();
    for (const ownerId of owners) {
      await this.scanOwnerStrategies(String(ownerId));
    }
  }

  private async runStrategyScan(ownerId: string, row: CandlestickStrategyConfigRecord) {
    if (!row.accountId || !isValidObjectId(row.accountId)) return;
    const account = await this.accounts.findOne({
      _id: row.accountId,
      ownerId: new Types.ObjectId(ownerId),
      connectionStatus: 'CONNECTED',
    }).exec();
    if (!account?.terminalId) return;

    const open = await this.rules?.of(ownerId);
    const config = { ...this.mapConfigRow(row), ...(open && !open.telegram ? { telegramChatId: undefined } : {}) };
    if (open && !open.allows('FOREX', row.strategyId)) {
      await this.signals.updateMany(
        { ownerId: new Types.ObjectId(ownerId), strategyId: row.strategyId, status: { $in: ['WAITING_FOR_ENTRY', 'CONFIRMED'] } },
        { $set: { status: 'CANCELLED' } },
      ).exec();
      await this.refreshOpenSignals(ownerId, config, account);
      return;
    }
    const bars = await this.loadBars(account, config.symbol, timeframeToMinutes(config.timeframe), 400);
    if (bars.length < 5) return;

    const spec = await this.connections.symbolSpecification(account.platform, account.terminalId, config.symbol);
    const pipSize = this.pip.getPipSize(config.symbol, config.broker, config.pipSizeOverride, spec);

    const pattern = this.engine.scanPattern(config, bars, pipSize);
    if (!pattern) {
      await this.refreshOpenSignals(ownerId, config, account);
      return;
    }

    const payload = this.engine.buildExecutableSignal(pattern, config, bars, pipSize);
    if (!payload) return;

    const exists = await this.signals.findOne({ signalId: payload.signalId }).exec();
    if (exists) {
      await this.refreshOpenSignals(ownerId, config, account);
      return;
    }

    payload.status = 'WAITING_FOR_ENTRY';
    const finalTp = payload.finalTakeProfit;
    if (finalTp === null) return;

    // Stored in real UTC: Telegram, signal history and the IST daily report read these.
    const toUtc = barTimeToUtc(bars);
    const doc = await this.signals.create({
      ownerId: new Types.ObjectId(ownerId),
      signalId: payload.signalId,
      strategyId: payload.strategyId,
      strategyName: payload.strategyName,
      symbol: payload.symbol,
      timeframe: payload.timeframe,
      signalType: payload.signalType,
      status: payload.status,
      entryType: payload.entryType,
      entryPrice: payload.entryPrice,
      patternHigh: payload.patternHigh,
      patternLow: payload.patternLow,
      stopLoss: payload.stopLoss,
      slBufferPips: payload.slBufferPips,
      pipSize: payload.pipSize,
      riskDistance: payload.riskDistance,
      rrTarget: payload.rrTarget,
      swingTarget: payload.swingTarget ?? undefined,
      finalTakeProfit: finalTp,
      selectedTpType: payload.selectedTpType,
      actualRiskReward: payload.actualRiskReward ?? undefined,
      signalTime: toUtc(payload.signalTime),
      candleCloseTime: toUtc(payload.candleCloseTime),
      patternBarIndices: payload.patternBarIndices,
      notificationFlags: {},
    });

    await this.performance.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId), strategyId: config.strategyId },
      { $inc: { totalSignals: 1 } },
      { upsert: true },
    ).exec();

    if (config.notificationsEnabled && config.telegramChatId) {
      await this.telegram.sendAlert(
        doc,
        config.telegramChatId,
        'CONFIRMED',
        payload.signalId,
        doc.notificationFlags ?? {},
      );
      doc.notificationFlags = doc.notificationFlags ?? {};
      await doc.save();
    }

    await this.refreshOpenSignals(ownerId, config, account);
  }

  private async refreshOpenSignals(
    ownerId: string,
    config: CandlestickStrategyConfig,
    account: BrokerAccount,
  ) {
    const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId!, config.symbol);
    const open = await this.signals.find({
      ownerId: new Types.ObjectId(ownerId),
      strategyId: config.strategyId,
      status: { $in: ['WAITING_FOR_ENTRY', 'ENTRY_TRIGGERED', 'CONFIRMED'] },
    }).exec();

    for (const row of open) {
      const prev = row.status;
      const next = this.engine.updateLifecycle(row, tick.bid, tick.ask);
      if (next === prev) continue;
      row.status = next;
      if (next === 'ENTRY_TRIGGERED') {
        row.notificationFlags = row.notificationFlags ?? {};
        if (config.notificationsEnabled && config.telegramChatId && config.notifyEntry) {
          await this.telegram.sendAlert(row, config.telegramChatId, 'ENTRY', row.signalId, row.notificationFlags);
        }
        await this.tryExecuteMt5Entry(ownerId, config, account, row);
      }
      if (next === 'TP_HIT' || next === 'SL_HIT') {
        const exitPrice = next === 'TP_HIT' ? row.finalTakeProfit : row.stopLoss;
        row.exitPrice = exitPrice;
        row.closedAt = Math.floor(Date.now() / 1000);
        row.netPnlPoints =
          row.signalType === 'BUY' ? exitPrice - row.entryPrice : row.entryPrice - exitPrice;
        await this.performance.findOneAndUpdate(
          { ownerId: new Types.ObjectId(ownerId), strategyId: config.strategyId },
          {
            $inc: {
              totalTrades: 1,
              wins: row.netPnlPoints > 0 ? 1 : 0,
              losses: row.netPnlPoints < 0 ? 1 : 0,
              tpHits: next === 'TP_HIT' ? 1 : 0,
              slHits: next === 'SL_HIT' ? 1 : 0,
              netPnlPoints: row.netPnlPoints,
            },
          },
          { upsert: true },
        ).exec();
        if (config.notificationsEnabled && config.telegramChatId && config.notifyTpSl) {
          row.notificationFlags = row.notificationFlags ?? {};
          await this.telegram.sendAlert(
            row,
            config.telegramChatId,
            next === 'TP_HIT' ? 'TP' : 'SL',
            `${row.signalId}:${next}`,
            row.notificationFlags,
          );
        }
      }
      await row.save();
    }
  }

  private mapConfigRow(row: CandlestickStrategyConfigRecord): CandlestickStrategyConfig {
    return {
      strategyId: row.strategyId,
      enabled: row.enabled,
      symbol: row.symbol,
      timeframe: row.timeframe,
      broker: row.broker,
      entryMode: row.entryMode,
      pipSizeOverride: row.pipSizeOverride,
      swingLeftBars: row.swingLeftBars,
      swingRightBars: row.swingRightBars,
      minimumRiskReward: row.minimumRiskReward,
      telegramChatId: row.telegramChatId,
      notificationsEnabled: row.notificationsEnabled,
      notifyPatternDetected: row.notifyPatternDetected,
      notifyConfirmed: row.notifyConfirmed,
      notifyEntry: row.notifyEntry,
      notifyTpSl: row.notifyTpSl,
      optionalBos: row.optionalBos,
      optionalFvg: row.optionalFvg,
      optionalVolume: row.optionalVolume,
      optionalEma: row.optionalEma,
      optionalAtrSlBuffer: row.optionalAtrSlBuffer,
      atrSlMultiplier: row.atrSlMultiplier,
      accountId: row.accountId,
      mt5AutoTradeEnabled: row.mt5AutoTradeEnabled ?? false,
      mt5Volume: row.mt5Volume ?? 0.01,
    };
  }

  private async tryExecuteMt5Entry(
    ownerId: string,
    config: CandlestickStrategyConfig,
    account: BrokerAccount,
    row: CandlestickSignalRecord,
  ): Promise<void> {
    if (!config.mt5AutoTradeEnabled) return;
    if (row.brokerOrderTicket) return;
    const accountId = config.accountId?.trim();
    if (!accountId || !isValidObjectId(accountId)) {
      row.mt5OrderError = 'MT5 auto-trade needs a valid broker account id in strategy config.';
      return;
    }
    if (account.tradingAllowed === false) {
      row.mt5OrderError = 'Trading is disabled for this broker account (allow trading on Broker accounts).';
      return;
    }
    const volume = Math.min(Math.max(config.mt5Volume ?? 0.01, 0.01), 100);
    const takeProfit = row.finalTakeProfit;
    if (!(takeProfit > 0) || !(row.stopLoss > 0)) {
      row.mt5OrderError = 'Signal missing stop loss or take profit for MT5 order.';
      return;
    }
    try {
      const placed = await this.brokerAccounts.placeOrder(ownerId, accountId, {
        symbol: config.symbol,
        side: row.signalType,
        volume,
        stopLoss: row.stopLoss,
        takeProfit,
        comment: CANDLESTICK_AUTO_TRADE_COMMENT,
      });
      const ticket = placed.execution.order;
      if (ticket) {
        row.brokerOrderTicket = ticket;
        row.mt5OrderError = undefined;
        this.logger.log(
          `Candlestick MT5 order ${ticket} ${row.signalType} ${config.symbol} strategy=${config.strategyId}`,
        );
      } else {
        row.mt5OrderError = 'Broker accepted order but no ticket was returned.';
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      row.mt5OrderError = msg;
      this.logger.warn(`Candlestick MT5 order failed strategy=${config.strategyId}: ${msg}`);
    }
  }

  /** The user's MT5 candles; without a connected account the free ones. */
  private async backtestBars(
    ownerId: string, accountId: string | undefined, symbol: string, minutes: number, maxBars: number, range?: IstRange,
  ): Promise<{ bars: PriceBar[]; free: boolean; brokerSpread?: number }> {
    // Candles before the first day are for the pattern and swing search; candle times are broker time, up to 3 hours ahead.
    const window = range && { fromTime: range.fromSec - WARMUP_BARS * minutes * 60, toTime: range.toSec + 3 * 3_600, maxBars: 20_000 };
    const account = await this.connectedAccount(ownerId, accountId);
    if (account) {
      try {
        const bars = window ? await this.loadBars(account, symbol, minutes, window.maxBars, window) : await this.loadBars(account, symbol, minutes, maxBars);
        const tick = isGold(symbol) ? undefined : await this.connections.symbolInfoTick(account.platform, account.terminalId!, symbol).catch(() => undefined);
        return { bars, free: false, ...(tick ? { brokerSpread: Math.max(0, tick.ask - tick.bid) } : {}) };
      } catch (error) {
        if (!(error instanceof MetaRpcTerminalNotFoundError)) throw error;
      }
    }
    const toTime = Math.floor(Date.now() / 1000);
    const period = minutes * 60;
    if (window) return { bars: await this.publicBars.history(symbol, period, { ...window, toTime: Math.min(window.toTime, toTime) }), free: true };
    return { bars: await this.publicBars.history(symbol, period, { fromTime: toTime - maxBars * period * 2, toTime, maxBars }), free: true };
  }

  /** Smaller broker candles over the trades, for the realistic result. Missing ones are left out. */
  private async finerCandles(ownerId: string, accountId: string | undefined, symbol: string, minutes: number, trades: Array<{ entryTime: number }>): Promise<CandleSeries[]> {
    const account = trades.length ? await this.connectedAccount(ownerId, accountId) : null;
    if (!account) return [];
    const range = { fromTime: trades[0].entryTime - 86_400, toTime: Math.floor(Date.now() / 1000) + 3 * 3_600 };
    const wanted = [1, 5, 15].filter((one) => one < minutes);
    const loaded = await Promise.all(wanted.map((one) => this.loadBars(account, symbol, one, 20_000, range).catch(() => [])));
    return loaded.flatMap((bars, i) => (bars.length ? [{ periodSec: wanted[i] * 60, bars }] : []));
  }

  /** The chosen account when it is connected, else any connected MT5 account of the user. */
  private async connectedAccount(ownerId: string, accountId?: string) {
    const connected = {
      ownerId: new Types.ObjectId(ownerId), platform: 'MT5' as const, connectionStatus: 'CONNECTED' as const, terminalId: { $exists: true, $ne: '' },
    };
    const chosen = accountId && isValidObjectId(accountId) ? await this.accounts.findOne({ ...connected, _id: accountId }).exec() : null;
    return chosen ?? this.accounts.findOne(connected).exec();
  }

  private async loadBars(
    account: { platform: 'MT4' | 'MT5'; terminalId?: string },
    symbol: string,
    timeframe: number,
    maxBars: number,
    range?: { fromTime: number; toTime: number },
  ): Promise<PriceBar[]> {
    return this.connections.priceHistory(account.platform, account.terminalId!, {
      symbol,
      timeframe,
      maxBars,
      ...(range ? { fromTime: range.fromTime, toTime: range.toTime, pageSize: 5_000 } : {}),
    });
  }
}

export { isCandlestickStrategyId };