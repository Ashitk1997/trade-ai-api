import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { StrategyAccessService } from '../access/strategy-access.service';
import {
  CandlestickStrategyId,
  CandlestickStrategyConfig,
  isCandlestickStrategyId,
} from '../candlestick-strategies/candlestick-strategy.types';
import { DynamicTakeProfitService } from '../candlestick-strategies/core/dynamic-take-profit.service';
import { PipCalculationService } from '../candlestick-strategies/core/pip-calculation.service';
import { RiskRewardCalculationService } from '../candlestick-strategies/core/risk-reward.service';
import { SwingDetectionService } from '../candlestick-strategies/core/swing-detection.service';
import { TimeframeBasedSlService } from '../candlestick-strategies/core/timeframe-sl.service';
import { SignalGenerationEngine } from '../candlestick-strategies/engines/signal-generation.engine';
import {
  defaultIndiaCandlestickConfig,
  candlestickStrategyMeta,
  indiaRowToEngineConfig,
  INDIA_CANDLESTICK_CATALOG,
} from './india-candlestick.catalog';
import { IndiaCandlestickTelegramService } from './india-candlestick-telegram.service';
import { isIndiaCashSessionOpen } from './india-session.util';
import { IndiaCandlestickConfigRecord } from './schemas/india-candlestick-config.schema';
import { IndiaCandlestickPerformanceRecord } from './schemas/india-candlestick-performance.schema';
import { IndiaCandlestickSignalRecord } from './schemas/india-candlestick-signal.schema';
import { IndiaCandlestickBacktestDto, UpsertIndiaCandlestickConfigDto } from './dto/india-candlestick-strategies.dto';
import { runCandlestickStrategyBacktest } from '../candlestick-strategies/candlestick-backtest.engine';
import { istCalendarDate } from '../strategies/strategy-ist-calendar.util';
import { instrumentDisplayName } from './upstox/upstox-interval.util';
import { UpstoxMarketDataService } from './upstox/upstox-market-data.service';

export function isIndiaCandlestickStrategyId(id: string): id is CandlestickStrategyId {
  return isCandlestickStrategyId(id);
}

@Injectable()
export class IndiaCandlestickStrategiesService {
  private readonly logger = new Logger(IndiaCandlestickStrategiesService.name);
  private readonly engine: SignalGenerationEngine;

  constructor(
    @InjectModel(IndiaCandlestickConfigRecord.name)
    private readonly configs: Model<IndiaCandlestickConfigRecord>,
    @InjectModel(IndiaCandlestickSignalRecord.name)
    private readonly signals: Model<IndiaCandlestickSignalRecord>,
    @InjectModel(IndiaCandlestickPerformanceRecord.name)
    private readonly performance: Model<IndiaCandlestickPerformanceRecord>,
    private readonly upstoxData: UpstoxMarketDataService,
    private readonly telegram: IndiaCandlestickTelegramService,
    private readonly pip: PipCalculationService,
    private readonly sl: TimeframeBasedSlService,
    private readonly tp: DynamicTakeProfitService,
    private readonly rr: RiskRewardCalculationService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {
    this.engine = new SignalGenerationEngine(this.pip, this.sl, this.tp, this.rr);
  }

  listStrategies() {
    return INDIA_CANDLESTICK_CATALOG;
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
      market: 'INDIA',
      dataSource: 'UPSTOX',
      config,
      performance: perf ?? { totalSignals: 0, totalTrades: 0, wins: 0, losses: 0 },
      lastSignal,
      activeSignal: active,
    };
  }

  async getConfig(ownerId: string, strategyId: CandlestickStrategyId) {
    const row = await this.configs.findOne({
      ownerId: new Types.ObjectId(ownerId),
      strategyId,
    }).lean();
    if (!row) return defaultIndiaCandlestickConfig(strategyId);
    return this.mapConfigRow(row);
  }

  async upsertConfig(
    ownerId: string,
    strategyId: CandlestickStrategyId,
    input: UpsertIndiaCandlestickConfigDto,
  ) {
    const base = defaultIndiaCandlestickConfig(strategyId);
    const ownerOid = new Types.ObjectId(ownerId);
    const existing = await this.configs.findOne({ ownerId: ownerOid, strategyId }).lean().exec();
    const prev = existing ? this.mapConfigRow(existing) : base;
    if (input.enabled && !prev.enabled) await this.rules?.assertStrategy(ownerId, 'INDIA', strategyId);
    await this.rules?.assertChat(ownerId, input.telegramChatId, prev.telegramChatId);
    const instrumentKey = (input.instrumentKey ?? prev.instrumentKey ?? base.instrumentKey).trim();
    const symbol = (
      input.symbol
      ?? prev.symbol
      ?? instrumentDisplayName(instrumentKey)
    ).trim().toUpperCase();
    const payload = {
      ownerId: ownerOid,
      strategyId,
      enabled: input.enabled ?? prev.enabled,
      instrumentKey,
      symbol,
      timeframe: input.timeframe ?? prev.timeframe,
      entryMode: input.entryMode ?? prev.entryMode,
      tickSizeOverride:
        input.tickSizeOverride !== undefined ? input.tickSizeOverride : prev.tickSizeOverride,
      swingLeftBars: input.swingLeftBars ?? prev.swingLeftBars,
      swingRightBars: input.swingRightBars ?? prev.swingRightBars,
      minimumRiskReward: input.minimumRiskReward ?? prev.minimumRiskReward,
      telegramChatId: input.telegramChatId !== undefined ? input.telegramChatId : prev.telegramChatId,
      notificationsEnabled: input.notificationsEnabled ?? prev.notificationsEnabled,
      notifyPatternDetected: input.notifyPatternDetected ?? prev.notifyPatternDetected,
      notifyConfirmed: input.notifyConfirmed ?? prev.notifyConfirmed,
      notifyEntry: input.notifyEntry ?? prev.notifyEntry,
      notifyTpSl: input.notifyTpSl ?? prev.notifyTpSl,
      optionsItmAlerts: input.optionsItmAlerts ?? prev.optionsItmAlerts ?? true,
      optionStrikeStep:
        input.optionStrikeStep !== undefined ? input.optionStrikeStep : prev.optionStrikeStep,
    };
    await this.configs
      .findOneAndUpdate(
        { ownerId: ownerOid, strategyId },
        { $set: payload },
        { upsert: true, returnDocument: 'after' },
      )
      .exec();
    return this.getConfig(ownerId, strategyId);
  }

  async listSignals(ownerId: string, strategyId: CandlestickStrategyId, limit = 50) {
    return this.signals
      .find({ ownerId: new Types.ObjectId(ownerId), strategyId })
      .sort({ signalTime: -1 })
      .limit(limit)
      .lean();
  }

  async runBacktest(
    ownerId: string,
    strategyId: CandlestickStrategyId,
    input: IndiaCandlestickBacktestDto,
  ) {
    const row = await this.configs.findOne({
      ownerId: new Types.ObjectId(ownerId),
      strategyId,
    }).lean();
    const defaults = defaultIndiaCandlestickConfig(strategyId);
    const instrumentKey = (input.instrumentKey ?? row?.instrumentKey ?? defaults.instrumentKey).trim();
    if (!instrumentKey) {
      throw new BadRequestException('instrumentKey is required (save India config or pass in body).');
    }
    const symbol = (input.symbol ?? row?.symbol ?? instrumentDisplayName(instrumentKey)).trim().toUpperCase();
    const timeframe = input.timeframe ?? row?.timeframe ?? defaults.timeframe;
    const toDate = (input.toDate ?? istCalendarDate(Math.floor(Date.now() / 1000))).trim();
    const fromDate = (input.fromDate ?? istCalendarDate(Math.floor(Date.now() / 1000) - 30 * 86_400)).trim();
    const maxBars = Math.min(Math.max(input.maxBars ?? 8000, 500), 20_000);
    const bars = await this.upstoxData.getBarsInDateRange(
      ownerId,
      instrumentKey,
      timeframe,
      fromDate,
      toDate,
      maxBars,
    );
    if (bars.length < 100) {
      throw new BadRequestException(
        `Insufficient Upstox history (${bars.length} bars). Check UPSTOX_ANALYTICS_TOKEN, instrument key, and date range.`,
      );
    }
    const engineConfig = indiaRowToEngineConfig({
      ...(row ?? (defaults as IndiaCandlestickConfigRecord)),
      strategyId,
      instrumentKey,
      symbol,
      timeframe,
      enabled: row?.enabled ?? false,
      entryMode: row?.entryMode ?? defaults.entryMode,
      tickSizeOverride: row?.tickSizeOverride,
      swingLeftBars: row?.swingLeftBars ?? defaults.swingLeftBars,
      swingRightBars: row?.swingRightBars ?? defaults.swingRightBars,
      minimumRiskReward: row?.minimumRiskReward ?? defaults.minimumRiskReward,
      telegramChatId: row?.telegramChatId,
      notificationsEnabled: row?.notificationsEnabled ?? defaults.notificationsEnabled,
      notifyPatternDetected: row?.notifyPatternDetected ?? defaults.notifyPatternDetected,
      notifyConfirmed: row?.notifyConfirmed ?? defaults.notifyConfirmed,
      notifyEntry: row?.notifyEntry ?? defaults.notifyEntry,
      notifyTpSl: row?.notifyTpSl ?? defaults.notifyTpSl,
      optionsItmAlerts: row?.optionsItmAlerts ?? defaults.optionsItmAlerts,
      optionStrikeStep: row?.optionStrikeStep,
    } as IndiaCandlestickConfigRecord);
    const spread = input.spread ?? 0;
    const { trades, report } = runCandlestickStrategyBacktest(
      strategyId,
      symbol,
      bars,
      { ...engineConfig, symbol, timeframe, broker: 'UPSTOX' },
      spread,
    );
    return {
      market: 'INDIA',
      dataSource: 'UPSTOX',
      instrumentKey,
      symbol,
      timeframe,
      fromDate,
      toDate,
      barsUsed: bars.length,
      trades,
      report,
    };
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

  async runAllEnabledScans(): Promise<void> {
    if (!isIndiaCashSessionOpen()) return;
    const owners = await this.configs.distinct('ownerId', { enabled: true }).exec();
    for (const ownerId of owners) {
      await this.scanOwnerStrategies(String(ownerId));
    }
  }

  async scanOwnerStrategies(ownerId: string): Promise<void> {
    const rows = await this.configs.find({ ownerId: new Types.ObjectId(ownerId), enabled: true }).exec();
    const barCache = new Map<string, Awaited<ReturnType<UpstoxMarketDataService['getBars']>>>();
    for (const row of rows) {
      try {
        await this.runStrategyScan(ownerId, row, barCache);
        await new Promise((r) => setTimeout(r, 250));
      } catch (err) {
        const detail =
          err instanceof Error && err.cause ? `${err.message} (${String(err.cause)})` : String(err);
        this.logger.error(`India strategy ${row.strategyId} failed: ${detail}`);
      }
    }
  }

  private async runStrategyScan(
    ownerId: string,
    row: IndiaCandlestickConfigRecord,
    barCache?: Map<string, Awaited<ReturnType<UpstoxMarketDataService['getBars']>>>,
  ) {
    if (!row.instrumentKey?.trim()) return;
    const open = await this.rules?.of(ownerId);
    const engineConfig = { ...indiaRowToEngineConfig(row), ...(open && !open.telegram ? { telegramChatId: undefined } : {}) };
    if (open && !open.allows('INDIA', row.strategyId)) {
      await this.signals.updateMany(
        { ownerId: new Types.ObjectId(ownerId), strategyId: row.strategyId, status: { $in: ['WAITING_FOR_ENTRY', 'CONFIRMED'] } },
        { $set: { status: 'CANCELLED' } },
      ).exec();
      await this.refreshOpenSignals(ownerId, engineConfig, row);
      return;
    }
    const cacheKey = `${row.instrumentKey}|${row.timeframe}`;
    let bars = barCache?.get(cacheKey);
    if (!bars) {
      bars = await this.upstoxData.getBars(ownerId, row.instrumentKey, row.timeframe, 400);
      barCache?.set(cacheKey, bars);
    }
    if (bars.length < 5) return;

    const pipSize = this.pip.getPipSize(
      engineConfig.symbol,
      'UPSTOX',
      row.tickSizeOverride,
      undefined,
    );

    const pattern = this.engine.scanPattern(engineConfig, bars, pipSize);
    if (!pattern) {
      await this.refreshOpenSignals(ownerId, engineConfig, row);
      return;
    }

    const payload = this.engine.buildExecutableSignal(pattern, engineConfig, bars, pipSize);
    if (!payload) return;

    const exists = await this.signals.findOne({ signalId: payload.signalId }).exec();
    if (exists) {
      await this.refreshOpenSignals(ownerId, engineConfig, row);
      return;
    }

    payload.status = 'WAITING_FOR_ENTRY';
    const finalTp = payload.finalTakeProfit;
    if (finalTp === null) return;

    const doc = await this.signals.create({
      ownerId: new Types.ObjectId(ownerId),
      signalId: payload.signalId,
      strategyId: payload.strategyId,
      strategyName: payload.strategyName,
      instrumentKey: row.instrumentKey,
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
      signalTime: payload.signalTime,
      candleCloseTime: payload.candleCloseTime,
      patternBarIndices: payload.patternBarIndices,
      notificationFlags: {},
    });

    await this.performance.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId), strategyId: engineConfig.strategyId },
      { $inc: { totalSignals: 1 } },
      { upsert: true },
    ).exec();

    if (engineConfig.notificationsEnabled && engineConfig.telegramChatId) {
      doc.notificationFlags = doc.notificationFlags ?? {};
      const sent = await this.telegram.sendAlert(
        doc,
        engineConfig.telegramChatId,
        'CONFIRMED',
        payload.signalId,
        doc.notificationFlags,
        this.telegramFormatOpts(row),
      );
      if (!sent.ok) {
        doc.notificationFlags[`tg:failed:CONFIRMED:${payload.signalId}`] = true;
      }
      await doc.save();
    }

    await this.refreshOpenSignals(ownerId, engineConfig, row);
  }

  private async refreshOpenSignals(
    ownerId: string,
    config: CandlestickStrategyConfig,
    row: IndiaCandlestickConfigRecord,
  ) {
    let bid = 0;
    let ask = 0;
    try {
      const ltp = await this.upstoxData.getLastPrice(ownerId, row.instrumentKey);
      if (ltp) {
        bid = ltp.bid;
        ask = ltp.ask;
      } else {
        const bars = await this.upstoxData.getBars(ownerId, row.instrumentKey, row.timeframe, 3);
        const last = bars[bars.length - 1];
        if (!last) return;
        bid = last.close;
        ask = last.close;
      }
    } catch (error) {
      this.logger.warn(
        `India LTP refresh skipped for ${row.strategyId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    const open = await this.signals.find({
      ownerId: new Types.ObjectId(ownerId),
      strategyId: config.strategyId,
      status: { $in: ['WAITING_FOR_ENTRY', 'ENTRY_TRIGGERED', 'CONFIRMED'] },
    }).exec();

    for (const sig of open) {
      const prev = sig.status;
      const next = this.engine.updateLifecycle(sig, bid, ask);
      if (next === prev) continue;
      sig.status = next;
      if (next === 'ENTRY_TRIGGERED') {
        sig.notificationFlags = sig.notificationFlags ?? {};
        if (config.notificationsEnabled && config.telegramChatId && config.notifyEntry) {
          await this.telegram.sendAlert(
            sig,
            config.telegramChatId,
            'ENTRY',
            sig.signalId,
            sig.notificationFlags,
            this.telegramFormatOpts(row),
          );
        }
      }
      if (next === 'TP_HIT' || next === 'SL_HIT') {
        const exitPrice = next === 'TP_HIT' ? sig.finalTakeProfit : sig.stopLoss;
        sig.exitPrice = exitPrice;
        sig.closedAt = Math.floor(Date.now() / 1000);
        sig.netPnlPoints =
          sig.signalType === 'BUY' ? exitPrice - sig.entryPrice : sig.entryPrice - exitPrice;
        await this.performance.findOneAndUpdate(
          { ownerId: new Types.ObjectId(ownerId), strategyId: config.strategyId },
          {
            $inc: {
              totalTrades: 1,
              wins: sig.netPnlPoints > 0 ? 1 : 0,
              losses: sig.netPnlPoints < 0 ? 1 : 0,
              tpHits: next === 'TP_HIT' ? 1 : 0,
              slHits: next === 'SL_HIT' ? 1 : 0,
              netPnlPoints: sig.netPnlPoints,
            },
          },
          { upsert: true },
        ).exec();
        if (config.notificationsEnabled && config.telegramChatId && config.notifyTpSl) {
          sig.notificationFlags = sig.notificationFlags ?? {};
          await this.telegram.sendAlert(
            sig,
            config.telegramChatId,
            next === 'TP_HIT' ? 'TP' : 'SL',
            `${sig.signalId}:${next}`,
            sig.notificationFlags,
            this.telegramFormatOpts(row),
          );
        }
      }
      await sig.save();
    }
  }

  private mapConfigRow(row: IndiaCandlestickConfigRecord) {
    return {
      strategyId: row.strategyId,
      enabled: row.enabled,
      instrumentKey: row.instrumentKey,
      symbol: row.symbol,
      timeframe: row.timeframe,
      entryMode: row.entryMode,
      tickSizeOverride: row.tickSizeOverride,
      swingLeftBars: row.swingLeftBars,
      swingRightBars: row.swingRightBars,
      minimumRiskReward: row.minimumRiskReward,
      telegramChatId: row.telegramChatId,
      notificationsEnabled: row.notificationsEnabled,
      notifyPatternDetected: row.notifyPatternDetected,
      notifyConfirmed: row.notifyConfirmed,
      notifyEntry: row.notifyEntry,
      notifyTpSl: row.notifyTpSl,
      optionsItmAlerts: row.optionsItmAlerts ?? true,
      optionStrikeStep: row.optionStrikeStep,
    };
  }

  private telegramFormatOpts(row: IndiaCandlestickConfigRecord) {
    return {
      optionsItmAlerts: row.optionsItmAlerts ?? true,
      optionStrikeStep: row.optionStrikeStep,
    };
  }
}