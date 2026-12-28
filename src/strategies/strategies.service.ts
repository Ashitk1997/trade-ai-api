import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcTerminalNotFoundError } from '../brokers/metarpc.types';
import { buildChartData } from './chart-data.builder';
import { BacktestReportDto, ChartDataDto, SaveStrategyProfileDto, StrategyLabDto } from './dto/strategy.dto';
import { PublicMarketBarsService } from './public-market-bars.service';
import {
  applyBacktestRunOptions,
  BACKTEST_PRESETS,
  backtestPriceHistoryQuery,
  barPeriodSeconds,
  EMA_200_BACKTEST_HISTORY_BARS,
  buildBacktestReport,
  getBacktestPreset,
  resolveBacktestRunPreset,
  scalpStopTimeframe,
} from './backtest-report';
import { ICHIMOKU_LIVE_BARS } from './ichimoku-cloud.live';
import { FVG_IFVG_ID, FVG_LIVE_BARS } from './fvg/fvg-ifvg.strategy';
import { mergedStrategyCatalog, mergeStrategyParams, STRATEGY_CATALOG, visibleStrategyCatalog, VISIBLE_STRATEGY_IDS } from './strategy-catalog';
import { StrategyProfile, StrategyProfileDocument } from './strategy-profile.schema';
import { evaluateLiveSignal, runBacktest, toForwardTestResult } from './strategy-runner';
import { loadGoldScalpH1BarSet } from './gold-scalping-h1.strategy';
import { loadGoldScalpM5BarSet } from './gold-scalping-m5.strategy';
import { loadGoldScalpBarSet } from './gold-scalping.strategy';
import { loadMtfTrendBarSet, MTF_BACKTEST_MAX_M5_BARS } from './mtf-trend-following.strategy';
import { chartBarsForSmartSr, loadSmartSrBarSet } from './smart-sr-breakout.strategy';
import { loadSweepBarSet, resolveLiquiditySweepMode, sweepBarsForMode } from './liquidity-sweep.strategy';
import { MT5_TF } from './mt5-timeframes';
import { completedBars } from './smc/smc-detect';
import { loadSmcBarSet, resolveSmcBacktestBars } from './smc/smc-gold.strategy';
import { barsForPdFvgScan, loadPdFvgFibVpBarSet, PD_FVG_D1_TF, PD_FVG_SIGNAL_TF_SEC } from './pd-fvg-fib-vp.strategy';
import { loadXauusdMrpcScalpBarSet } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import {
  isXauusdMrpcStrategyId,
  isXauusdMrpcSwingStrategyId,
  mrpcSwingChartTimeframe,
  mrpcSwingDisplayBars,
  mrpcSwingEntryTf,
} from './xauusd-mrpc-family.util';
import { isSmcGoldStrategy } from './smc/smc-strategy.util';
import {
  pickSmcDisplayBars,
  pickSweepDisplayBars,
  reconcileChartTimeframe,
} from './strategy-bar-timeframe.util';
import { PriceBar, StrategyParams, usesPdDayBars } from './strategy.types';
import {
  validateBacktestProtectionSettings as validateBacktestProtection,
  type BacktestProfitProtection,
} from './profit-protection-backtest';

@Injectable()
export class StrategiesService {
  constructor(
    @InjectModel(StrategyProfile.name) private readonly profiles: Model<StrategyProfile>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
    private readonly publicBars: PublicMarketBarsService,
  ) {}

  catalog() {
    return mergedStrategyCatalog();
  }

  backtestPresets() {
    const allow = new Set<string>(VISIBLE_STRATEGY_IDS);
    return BACKTEST_PRESETS.filter((preset) => allow.has(preset.strategyId));
  }

  async listProfiles(ownerId: string) {
    const rows = await this.profiles
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .sort({ updatedAt: -1 })
      .exec();
    return rows.map((row) => this.toPublicProfile(row));
  }

  async saveProfile(ownerId: string, input: SaveStrategyProfileDto) {
    const params = mergeStrategyParams(input.strategyId, input.params);
    const autoName = `${input.strategyId} · ${input.symbol.trim()} · ${input.timeframe ?? 5}`;
    const payload = {
      ownerId: new Types.ObjectId(ownerId),
      name: (input.name?.trim() || autoName).slice(0, 80),
      strategyId: input.strategyId,
      symbol: input.symbol.trim(),
      volume: input.volume,
      timeframe: input.timeframe ?? 5,
      params,
      accountId: input.accountId ? new Types.ObjectId(input.accountId) : undefined,
    };

    if (input.id) {
      const updated = await this.profiles.findOneAndUpdate(
        { _id: input.id, ownerId: new Types.ObjectId(ownerId) },
        { $set: payload },
        { returnDocument: 'after' },
      ).exec();
      if (!updated) throw new NotFoundException('Strategy profile not found.');
      return this.toPublicProfile(updated);
    }

    try {
      const created = await this.profiles.create(payload);
      return this.toPublicProfile(created);
    } catch (error) {
      if (this.isDuplicateKey(error)) {
        throw new ConflictException('A strategy with this name already exists.');
      }
      throw error;
    }
  }

  async backtest(ownerId: string, input: StrategyLabDto) {
    validateBacktestProtection(input.profitProtection, input.symbol);
    if (input.profitProtection && input.strategyId !== 'GOLD_SCALP') {
      throw new BadRequestException('Profit protection is supported only for GOLD_SCALP in quick backtest.');
    }
    const account = await this.requireConnectedAccount(ownerId, input.accountId);
    const params = mergeStrategyParams(input.strategyId, input.params) as StrategyParams;
    if (isSmcGoldStrategy(input.strategyId)) {
      const smcBars = await this.loadSmc(account, input.symbol);
      return runBacktest({
        strategyId: input.strategyId,
        symbol: input.symbol.trim(),
        timeframe: 15,
        bars: smcBars.m15,
        params,
        smcBars,
      });
    }
    if (input.strategyId === 'LIQUIDITY_SWEEP') {
      const tf = input.timeframe ?? 15;
      const sweepBars = await loadSweepBarSet(
        (timeframe, maxBars) => this.loadBars(account, input.symbol, timeframe, maxBars),
      );
      return runBacktest({
        strategyId: input.strategyId,
        symbol: input.symbol.trim(),
        timeframe: tf,
        bars: sweepBarsForMode(sweepBars, resolveLiquiditySweepMode(tf)),
        params,
        sweepBars,
      });
    }
    if (input.strategyId === 'GOLD_SCALP' || input.strategyId === 'GOLD_SCALP_2H4' || input.strategyId === 'GOLD_SCALP_SWEEP') {
      const goldScalpBars = await loadGoldScalpBarSet(
        (timeframe, maxBars) => this.loadBars(account, input.symbol, timeframe, maxBars),
      );
      return runBacktest({
        strategyId: input.strategyId,
        symbol: input.symbol.trim(),
        timeframe: 16388,
        bars: goldScalpBars.h4,
        params,
        goldScalpBars,
        profitProtection: input.profitProtection,
        lots: input.lots,
      });
    }
    if (input.strategyId === 'GOLD_SCALP_M5') {
      const goldScalpM5Bars = await loadGoldScalpM5BarSet(
        (timeframe, maxBars) => this.loadBars(account, input.symbol, timeframe, maxBars),
      );
      return runBacktest({
        strategyId: input.strategyId,
        symbol: input.symbol.trim(),
        timeframe: 5,
        bars: goldScalpM5Bars.m5,
        params,
        goldScalpM5Bars,
      });
    }
    if (isXauusdMrpcStrategyId(input.strategyId)) {
      const xauusdMrpcScalpBars = await loadXauusdMrpcScalpBarSet(
        (timeframe, maxBars) => this.loadBars(account, input.symbol, timeframe, maxBars),
      );
      const swing = isXauusdMrpcSwingStrategyId(input.strategyId);
      return runBacktest({
        strategyId: input.strategyId,
        symbol: input.symbol.trim(),
        timeframe: swing ? mrpcSwingChartTimeframe(input.strategyId) : 5,
        bars: swing
          ? mrpcSwingDisplayBars(xauusdMrpcScalpBars, input.strategyId)
          : xauusdMrpcScalpBars.m5,
        params,
        xauusdMrpcScalpBars,
      });
    }
    const bars = await this.loadBars(account, input.symbol, input.timeframe ?? 5, input.maxBars ?? 200);
    return runBacktest({
      strategyId: input.strategyId,
      symbol: input.symbol.trim(),
      timeframe: input.timeframe ?? 5,
      bars,
      params,
    });
  }

  async backtestReport(ownerId: string, input: BacktestReportDto) {
    validateBacktestProtection(input.profitProtection, input.symbol);
    const basePreset = input.presetId
      ? getBacktestPreset(input.presetId)
      : input.strategyId
        ? resolveBacktestRunPreset(input.strategyId)
        : undefined;
    if (!basePreset) {
      throw new BadRequestException('Select a strategy for the backtest.');
    }
    if (input.profitProtection && basePreset.strategyId === 'ICHIMOKU_CLOUD') {
      throw new BadRequestException('Ichimoku Cloud has its own exit: turn profit protection off for this backtest.');
    }
    const preset = applyBacktestRunOptions(basePreset, {
      timeframe: input.timeframe,
      bothTimeframes: input.bothTimeframes,
    });
    const fromSec = Math.floor(new Date(`${input.fromDate}T00:00:00+05:30`).getTime() / 1000);
    const toSec = Math.floor(new Date(`${input.toDate}T23:59:59+05:30`).getTime() / 1000);
    if (!Number.isFinite(fromSec) || !Number.isFinite(toSec) || toSec < fromSec) {
      throw new BadRequestException('The date range is invalid.');
    }
    const account = await this.resolveChartMt5Account(ownerId, input.accountId);
    const historyTelemetry = { usedPublicFallback: false };
    const params = mergeStrategyParams(preset.strategyId, input.params);
    const runPreset = preset;
    const emaDepth = runPreset.strategyId === 'EMA_200_CROSS' ? EMA_200_BACKTEST_HISTORY_BARS : undefined;
    const load = (timeframe: number, requestedMax?: number) => {
      const query = backtestPriceHistoryQuery(fromSec, toSec, timeframe, undefined, requestedMax ?? emaDepth);
      return this.loadBacktestBars(account, input.symbol, timeframe, query, historyTelemetry);
    };
    /** A strategy that reads several timeframes gets the chosen one in place of its own entry frame. */
    const frame = runPreset.timeframe;
    const stopFrame = scalpStopTimeframe(frame);
    let bars: PriceBar[] = [];
    let barsM15: PriceBar[] | undefined;
    let smcBars;
    let sweepBars;
    let goldScalpBars;
    let goldScalpH1Bars;
    let goldScalpM5Bars;
    let mtfTrendBars;
    let xauusdMrpcScalpBars;
    let d1Bars: PriceBar[] | undefined;
    if (
      runPreset.strategyId === 'GOLD_SCALP'
      || runPreset.strategyId === 'GOLD_SCALP_2H4'
      || runPreset.strategyId === 'GOLD_SCALP_SWEEP'
    ) {
      const [h4, h1] = await Promise.all([load(frame), load(stopFrame)]);
      goldScalpBars = { h4, h1 };
      bars = goldScalpBars.h4;
    } else if (runPreset.strategyId === 'GOLD_SCALP_H1') {
      const [h1, m15] = await Promise.all([load(frame), load(stopFrame)]);
      goldScalpH1Bars = { h1, m15 };
      bars = goldScalpH1Bars.h1;
    } else if (runPreset.strategyId === 'GOLD_SCALP_M5') {
      const [m5, m1] = await Promise.all([load(frame), load(stopFrame)]);
      goldScalpM5Bars = { m5, m1 };
      bars = goldScalpM5Bars.m5;
    } else if (isXauusdMrpcStrategyId(runPreset.strategyId)) {
      xauusdMrpcScalpBars = await loadXauusdMrpcScalpBarSet((tf, max) => load(tf, max), toSec);
      const swing = isXauusdMrpcSwingStrategyId(runPreset.strategyId);
      if (frame !== (swing ? mrpcSwingChartTimeframe(runPreset.strategyId) : 5)) {
        const slot = !swing ? 'm5' : mrpcSwingEntryTf(runPreset.strategyId) === 'H4' ? 'h4' : 'h1';
        xauusdMrpcScalpBars[slot] = completedBars(await load(frame), barPeriodSeconds(frame), toSec);
      }
      bars = isXauusdMrpcSwingStrategyId(runPreset.strategyId)
        ? mrpcSwingDisplayBars(xauusdMrpcScalpBars, runPreset.strategyId)
        : xauusdMrpcScalpBars.m5;
    } else if (runPreset.strategyId === 'MTF_TREND_FOLLOWING' || runPreset.strategyId === 'SMART_SR_BREAKOUT') {
      const m5Query = backtestPriceHistoryQuery(fromSec, toSec, 5, undefined, MTF_BACKTEST_MAX_M5_BARS);
      const m5Max = Math.min(m5Query.maxBars, MTF_BACKTEST_MAX_M5_BARS);
      const loadTf = async (timeframe: number, requestedMax?: number) => {
        const cap = timeframe === 5 ? m5Max : requestedMax;
        const query = backtestPriceHistoryQuery(fromSec, toSec, timeframe, undefined, cap);
        return this.loadBacktestBars(account, input.symbol, timeframe, {
          ...query,
          maxBars: Math.min(query.maxBars, cap ?? query.maxBars),
        }, historyTelemetry);
      };
      mtfTrendBars = await loadMtfTrendBarSet(
        (tf, max) => loadTf(tf, tf === 5 ? m5Max : max),
        m5Max,
      );
      if (runPreset.strategyId === 'SMART_SR_BREAKOUT') {
        bars = frame === 1 || frame === MT5_TF.D1 ? await load(frame) : chartBarsForSmartSr(mtfTrendBars, frame);
      } else {
        if (frame !== 5) mtfTrendBars.m5 = await load(frame);
        bars = mtfTrendBars.m5;
      }
    } else if (isSmcGoldStrategy(runPreset.strategyId)) {
      const [m5, m15, h1, h4] = await Promise.all([load(5), load(15), load(16385), load(16388)]);
      smcBars = { m5, m15, h1, h4 };
      bars = await resolveSmcBacktestBars(smcBars, runPreset.timeframe, load);
    } else if (runPreset.strategyId === 'LIQUIDITY_SWEEP') {
      sweepBars = await loadSweepBarSet(
        (tf) => load(tf),
        toSec,
        backtestPriceHistoryQuery(fromSec, toSec, 5).maxBars,
      );
      bars = frame === 1 || frame === MT5_TF.H4
        ? completedBars(await load(frame), barPeriodSeconds(frame), toSec)
        : sweepBarsForMode(sweepBars, resolveLiquiditySweepMode(frame));
    } else if (usesPdDayBars(runPreset.strategyId)) {
      /** Warmup only (no 2000-bar floor) — fewer MetaRPC pages for short IST ranges. */
      const PDH_M15_WARMUP = 800;
      const PDH_D1_WARMUP = 90;
      const m15Query = backtestPriceHistoryQuery(fromSec, toSec, frame, PDH_M15_WARMUP);
      const d1Query = backtestPriceHistoryQuery(fromSec, toSec, PD_FVG_D1_TF, PDH_D1_WARMUP);
      const d1Load = { ...d1Query, maxBars: Math.min(250, Math.max(d1Query.maxBars, 100)) };
      // Broker D1 boundaries and broker prices only: never fall back to the public (futures) feed.
      if (!account?.terminalId) {
        throw new ConflictException(
          'Connect an MT5 account for the PDH/PDL backtest — it uses MetaRPC broker candles, not public data.',
        );
      }
      const loadBroker = (timeframe: number, query: { maxBars: number; fromTime?: number; toTime?: number }) =>
        this.loadBars(account, input.symbol.trim(), timeframe, query.maxBars, { fromTime: query.fromTime, toTime: query.toTime })
          .catch((error: unknown) => {
            if (error instanceof MetaRpcTerminalNotFoundError) {
              throw new ConflictException('MT5 terminal session expired — connect the account again, then rerun the backtest.');
            }
            throw error;
          });
      const [m15, d1] = await Promise.all([loadBroker(frame, m15Query), loadBroker(PD_FVG_D1_TF, d1Load)]);
      const scanNow = Math.min(toSec, Math.floor(Date.now() / 1000));
      bars = barsForPdFvgScan(m15, barPeriodSeconds(frame), scanNow);
      d1Bars = d1;
    } else if (runPreset.bothTimeframes) {
      const [m5, m15] = await Promise.all([load(5), load(15)]);
      bars = m5;
      barsM15 = m15;
    } else {
      bars = await load(runPreset.timeframe);
    }
    return buildBacktestReport({
      preset: runPreset,
      symbol: input.symbol.trim(),
      params,
      bars,
      barsM15,
      smcBars,
      sweepBars,
      goldScalpBars,
      goldScalpH1Bars,
      goldScalpM5Bars,
      mtfTrendBars,
      xauusdMrpcScalpBars,
      d1Bars,
      fromDate: input.fromDate,
      toDate: input.toDate,
      fromSec,
      toSec,
      lots: input.lots ?? 0.01,
      usdInr: 1,
      rateSource: 'manual',
      spread: input.spread ?? 0,
      slippage: input.slippage ?? 0,
      exitMode: input.exitMode,
      maxStopLossPoints: input.maxStopLossPoints,
      tradingDays: input.tradingDays,
      loadedAt: new Date().toISOString(),
      challengeTier: input.challengeTier,
      historyProvider:
        account?.terminalId && !historyTelemetry.usedPublicFallback ? 'MT5' : 'public',
      profitProtection: input.profitProtection,
    });
  }

  async chartData(ownerId: string, input: ChartDataDto) {
    if (usesPdDayBars(input.strategyId)) {
      input = { ...input, timeframe: 15 };
    }
    const account = await this.resolveChartMt5Account(ownerId, input.accountId);
    const dataSource: 'mt5' | 'public' = account ? 'mt5' : 'public';
    const accountSummaryP =
      account && account.terminalId
        ? this.connections
            .accountSummary(account.platform, account.terminalId)
            .then((summary) => summary as { balance?: number; equity?: number; profit?: number; currency?: string })
            .catch(() => undefined)
        : Promise.resolve(undefined);

    const fetchBars = (
      symbol: string,
      timeframe: number,
      maxBars: number,
      range?: { fromTime?: number; toTime?: number },
    ): Promise<PriceBar[]> => {
      if (account?.terminalId) {
        return this.loadBars(account, symbol, timeframe, maxBars, range);
      }
      if (range?.fromTime || range?.toTime) {
        return this.publicBars.load(symbol, timeframe, Math.max(maxBars, EMA_200_BACKTEST_HISTORY_BARS));
      }
      return this.publicBars.load(symbol, timeframe, maxBars);
    };

    const params = mergeStrategyParams(input.strategyId, input.params) as StrategyParams;
    const pdFvg = usesPdDayBars(input.strategyId);
    if (pdFvg && !account?.terminalId) {
      throw new ConflictException(
        'Connect an MT5 account for the PDH/PDL live chart — this strategy uses MetaRPC broker candles, not public Yahoo data.',
      );
    }
    const maxBars =
      input.strategyId === 'EMA_200_CROSS'
        ? Math.max(input.maxBars ?? EMA_200_BACKTEST_HISTORY_BARS, EMA_200_BACKTEST_HISTORY_BARS)
        : pdFvg
          ? Math.max(input.maxBars ?? 2000, 2000)
          : input.maxBars ?? 300;
    const smc = isSmcGoldStrategy(input.strategyId);
    const goldScalp =
      input.strategyId === 'GOLD_SCALP'
      || input.strategyId === 'GOLD_SCALP_2H4'
      || input.strategyId === 'GOLD_SCALP_SWEEP';
    const goldScalpH1 = input.strategyId === 'GOLD_SCALP_H1';
      const goldScalpM5 = input.strategyId === 'GOLD_SCALP_M5';
    const smartSr = input.strategyId === 'SMART_SR_BREAKOUT';
    const mrpcScalp = isXauusdMrpcStrategyId(input.strategyId);
    const sweep = input.strategyId === 'LIQUIDITY_SWEEP';
    const smcBars = smc ? await loadSmcBarSet((tf, limit) => fetchBars(input.symbol, tf, limit)) : undefined;
    const goldScalpBars = goldScalp
      ? await loadGoldScalpBarSet((tf, limit) => fetchBars(input.symbol, tf, limit))
      : undefined;
    const goldScalpH1Bars = goldScalpH1
      ? await loadGoldScalpH1BarSet((tf, limit) => fetchBars(input.symbol, tf, limit))
      : undefined;
    const goldScalpM5Bars = goldScalpM5
      ? await loadGoldScalpM5BarSet((tf, limit) => fetchBars(input.symbol, tf, limit))
      : undefined;
    const mtfTrendBars = smartSr
      ? await loadSmartSrBarSet((tf, limit) => fetchBars(input.symbol, tf, limit))
      : undefined;
    const xauusdMrpcScalpBars = mrpcScalp
      ? await loadXauusdMrpcScalpBarSet((tf, limit) => fetchBars(input.symbol, tf, limit))
      : undefined;
    const sweepBars = sweep
      ? await loadSweepBarSet((timeframe, barsLimit) => fetchBars(input.symbol, timeframe, barsLimit), undefined, maxBars)
      : undefined;
    const requestedTf = goldScalp ? 16388 : goldScalpH1 ? 16385 : goldScalpM5 ? 5 : input.timeframe ?? 5;
    let bars: PriceBar[];
    let rangeFromSec: number | undefined;
    let rangeToSec: number | undefined;
    let rangeFromDate: string | undefined;
    let rangeToDate: string | undefined;
    if (input.strategyId === 'EMA_200_CROSS' && input.historyToDate) {
      rangeToDate = input.historyToDate;
      rangeFromDate = input.historyFromDate ?? input.historyToDate;
      rangeFromSec = Math.floor(new Date(`${rangeFromDate}T00:00:00+05:30`).getTime() / 1000);
      rangeToSec = Math.floor(new Date(`${rangeToDate}T23:59:59+05:30`).getTime() / 1000);
      const query = backtestPriceHistoryQuery(rangeFromSec, rangeToSec, requestedTf, undefined, EMA_200_BACKTEST_HISTORY_BARS);
      bars = await fetchBars(input.symbol, requestedTf, query.maxBars, {
        fromTime: query.fromTime,
        toTime: query.toTime,
      });
    } else if (goldScalp && goldScalpBars) {
      bars = goldScalpBars.h4;
    } else if (goldScalpH1 && goldScalpH1Bars) {
      bars = goldScalpH1Bars.h1;
    } else if (goldScalpM5 && goldScalpM5Bars) {
      bars = goldScalpM5Bars.m5;
    } else if (smartSr && mtfTrendBars) {
      bars = chartBarsForSmartSr(mtfTrendBars, requestedTf);
    } else if (mrpcScalp && xauusdMrpcScalpBars) {
      bars = isXauusdMrpcSwingStrategyId(input.strategyId)
        ? mrpcSwingDisplayBars(xauusdMrpcScalpBars, input.strategyId)
        : xauusdMrpcScalpBars.m5;
    } else if (pdFvg && account) {
      const pdBars = await loadPdFvgFibVpBarSet((tf, limit) => fetchBars(input.symbol, tf, limit));
      bars = pdBars.m15;
      const d1Bars = pdBars.d1;
      const chartTf = reconcileChartTimeframe(15, bars);
      const chart = buildChartData({
        strategyId: input.strategyId,
        symbol: input.symbol.trim(),
        timeframe: chartTf,
        bars,
        params,
        d1Bars,
        rangeFromSec,
        rangeToSec,
        rangeFromDate,
        rangeToDate,
      });
      const accountSummary = await accountSummaryP;
      return { ...chart, dataSource: 'mt5' as const, accountSummary };
    } else if (smc && smcBars) {
      const loaded =
        requestedTf === 1 || requestedTf === MT5_TF.D1
          ? await fetchBars(input.symbol, requestedTf, maxBars)
          : undefined;
      bars = pickSmcDisplayBars(smcBars, requestedTf, loaded);
    } else if (sweep && sweepBars) {
      const loaded =
        requestedTf === 1 || requestedTf === MT5_TF.H4 || requestedTf === MT5_TF.D1
          ? await fetchBars(input.symbol, requestedTf, maxBars)
          : undefined;
      bars = pickSweepDisplayBars(sweepBars, requestedTf, loaded);
    } else {
      bars = await fetchBars(input.symbol, requestedTf, maxBars);
    }
    const chartTf = reconcileChartTimeframe(requestedTf, bars);
    const chart = buildChartData({
      strategyId: input.strategyId,
      symbol: input.symbol.trim(),
      timeframe: chartTf,
      bars,
      params,
      smcBars,
      goldScalpBars,
      goldScalpH1Bars,
      goldScalpM5Bars,
      mtfTrendBars,
      xauusdMrpcScalpBars,
      sweepBars,
      sweepTimeframe: sweep ? requestedTf : undefined,
      rangeFromSec,
      rangeToSec,
      rangeFromDate,
      rangeToDate,
    });

    const accountSummary = await accountSummaryP;

    return {
      ...chart,
      account: accountSummary,
      dataSource,
      dataSourceNote:
        dataSource === 'public'
          ? 'Delayed public candles (not broker live). Connect MT5 for exact symbol prices and tick stream.'
          : undefined,
    };
  }

  async forwardTest(ownerId: string, input: StrategyLabDto) {
    const account = await this.requireConnectedAccount(ownerId, input.accountId);
    const params = mergeStrategyParams(input.strategyId, input.params) as StrategyParams;
    const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId!, input.symbol.trim());
    let bars: PriceBar[] | undefined;
    let smcBars;
    if (isSmcGoldStrategy(input.strategyId)) {
      smcBars = await this.loadSmc(account, input.symbol);
    } else if (input.strategyId === 'LIQUIDITY_SWEEP') {
      const tf = input.timeframe ?? 15;
      const sweepBars = await loadSweepBarSet(
        (timeframe, maxBars) => this.loadBars(account, input.symbol, timeframe, maxBars),
      );
      const evaluation = evaluateLiveSignal({
        strategyId: input.strategyId,
        params,
        symbol: input.symbol.trim(),
        ask: tick.ask,
        bid: tick.bid,
        sweepBars,
        sweepTimeframe: tf,
      });
      return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
    } else if (
      input.strategyId === 'GOLD_SCALP'
      || input.strategyId === 'GOLD_SCALP_2H4'
      || input.strategyId === 'GOLD_SCALP_SWEEP'
    ) {
      const goldScalpBars = await loadGoldScalpBarSet((tf, max) => this.loadBars(account, input.symbol, tf, max));
      bars = goldScalpBars.h4;
      const evaluation = evaluateLiveSignal({
        strategyId: input.strategyId,
        params,
        symbol: input.symbol.trim(),
        ask: tick.ask,
        bid: tick.bid,
        bars,
        goldScalpBars,
      });
      return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
    } else if (input.strategyId === 'GOLD_SCALP_H1') {
      const goldScalpH1Bars = await loadGoldScalpH1BarSet((tf, max) => this.loadBars(account, input.symbol, tf, max));
      bars = goldScalpH1Bars.h1;
      const evaluation = evaluateLiveSignal({
        strategyId: input.strategyId,
        params,
        symbol: input.symbol.trim(),
        ask: tick.ask,
        bid: tick.bid,
        bars,
        goldScalpH1Bars,
      });
      return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
    } else if (input.strategyId === 'GOLD_SCALP_M5') {
      const goldScalpM5Bars = await loadGoldScalpM5BarSet((tf, max) => this.loadBars(account, input.symbol, tf, max));
      bars = goldScalpM5Bars.m5;
      const evaluation = evaluateLiveSignal({
        strategyId: input.strategyId,
        params,
        symbol: input.symbol.trim(),
        ask: tick.ask,
        bid: tick.bid,
        bars,
        goldScalpM5Bars,
      });
      return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
    } else if (isXauusdMrpcStrategyId(input.strategyId)) {
      const xauusdMrpcScalpBars = await loadXauusdMrpcScalpBarSet(
        (tf, max) => this.loadBars(account, input.symbol, tf, max),
      );
      bars = isXauusdMrpcSwingStrategyId(input.strategyId)
        ? mrpcSwingDisplayBars(xauusdMrpcScalpBars, input.strategyId)
        : xauusdMrpcScalpBars.m5;
      const evaluation = evaluateLiveSignal({
        strategyId: input.strategyId,
        params,
        symbol: input.symbol.trim(),
        ask: tick.ask,
        bid: tick.bid,
        bars,
        xauusdMrpcScalpBars,
      });
      return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
    } else if (input.strategyId === 'SMART_SR_BREAKOUT') {
      const mtfTrendBars = await loadSmartSrBarSet((tf, max) => this.loadBars(account, input.symbol, tf, max));
      const chartTf = input.timeframe ?? 15;
      const evaluation = evaluateLiveSignal({
        strategyId: input.strategyId,
        params,
        symbol: input.symbol.trim(),
        ask: tick.ask,
        bid: tick.bid,
        bars: chartBarsForSmartSr(mtfTrendBars, chartTf),
        mtfTrendBars,
        sweepTimeframe: chartTf,
      });
      return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
    } else if (input.strategyId === 'EMA_200_CROSS') {
      const [m5, m15] = await Promise.all([
        this.loadBars(account, input.symbol, 5, 300),
        this.loadBars(account, input.symbol, 15, 300),
      ]);
      bars = input.timeframe === 15 ? m15 : m5;
      const evaluation = evaluateLiveSignal({
        strategyId: input.strategyId,
        params,
        symbol: input.symbol.trim(),
        ask: tick.ask,
        bid: tick.bid,
        bars,
        emaBars: { m5, m15 },
      });
      return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
    } else if (usesPdDayBars(input.strategyId)) {
      const pdBars = await loadPdFvgFibVpBarSet(
        (tf, max) => this.loadBars(account, input.symbol, tf, max),
      );
      bars = pdBars.m15;
      const evaluation = evaluateLiveSignal({
        strategyId: input.strategyId,
        params,
        symbol: input.symbol.trim(),
        ask: tick.ask,
        bid: tick.bid,
        bars: pdBars.m15,
        d1Bars: pdBars.d1,
        smcBars,
      });
      return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
    } else if (input.strategyId !== 'AI_MOMENTUM') {
      const history = input.strategyId === 'ICHIMOKU_CLOUD' ? ICHIMOKU_LIVE_BARS : input.strategyId === FVG_IFVG_ID ? FVG_LIVE_BARS : input.maxBars ?? (input.strategyId === 'SILVER_BULLET' && (input.timeframe ?? 5) <= 1
        ? 960
        : input.strategyId === 'SIDEWAYS_BREAKOUT' || input.strategyId === 'SIDEWAYS_BREAKOUT_V2' || input.strategyId === 'SIDEWAYS_BREAKOUT_V3' || input.strategyId === 'VOLATILITY_BREAKOUT' || input.strategyId === 'BREAKOUT_RETEST_FIB' || input.strategyId === 'SILVER_BULLET' || input.strategyId === 'XAUUSD_SESSION_BREAKOUT' || input.strategyId === 'RANGE_TRADING'
          ? 300
          : 120);
      bars = await this.loadBars(account, input.symbol, input.timeframe ?? 5, history);
    }
    const evaluation = evaluateLiveSignal({
      strategyId: input.strategyId,
      params,
      symbol: input.symbol.trim(),
      ask: tick.ask,
      bid: tick.bid,
      bars,
      smcBars,
    });
    return toForwardTestResult(input.strategyId, input.symbol.trim(), evaluation, tick);
  }

  private async loadSmc(
    account: { platform: 'MT4' | 'MT5'; terminalId?: string },
    symbol: string,
  ) {
    return loadSmcBarSet((timeframe, maxBars) => this.loadBars(account, symbol, timeframe, maxBars));
  }

  private async loadBars(
    account: { platform: 'MT4' | 'MT5'; terminalId?: string },
    symbol: string,
    timeframe: number,
    maxBars: number,
    range?: { fromTime?: number; toTime?: number },
  ): Promise<PriceBar[]> {
    return this.connections.priceHistory(account.platform, account.terminalId!, {
      symbol: symbol.trim(),
      timeframe,
      maxBars,
      fromTime: range?.fromTime,
      toTime: range?.toTime,
    });
  }

  private async loadBacktestBars(
    account: { platform: 'MT4' | 'MT5'; terminalId?: string } | null,
    symbol: string,
    timeframe: number,
    query: { maxBars: number; fromTime?: number; toTime?: number },
    telemetry?: { usedPublicFallback?: boolean },
  ): Promise<PriceBar[]> {
    const trimmed = symbol.trim();
    if (account?.terminalId) {
      try {
        return await this.loadBars(account, trimmed, timeframe, query.maxBars, {
          fromTime: query.fromTime,
          toTime: query.toTime,
        });
      } catch (error) {
        if (!(error instanceof MetaRpcTerminalNotFoundError)) throw error;
        if (telemetry) telemetry.usedPublicFallback = true;
      }
    }
    const period = barPeriodSeconds(timeframe);
    const toTime = query.toTime ?? Math.floor(Date.now() / 1000);
    if (period > 86_400) {
      const raw = await this.publicBars.load(trimmed, timeframe, query.maxBars);
      return raw.filter((bar) => bar.time >= (query.fromTime ?? 0) && bar.time <= toTime);
    }
    return this.publicBars.history(trimmed, period, {
      fromTime: query.fromTime ?? toTime - query.maxBars * period * 2, toTime, maxBars: query.maxBars,
    });
  }

  private async findConnectedAccount(ownerId: string) {
    const account = await this.accounts.findOne({
      ownerId: new Types.ObjectId(ownerId),
      platform: 'MT5',
      connectionStatus: 'CONNECTED',
    }).exec();
    if (!account?.terminalId) {
      throw new ConflictException('Connect an MT5 account before running a backtest.');
    }
    return account;
  }

  private async resolveChartMt5Account(ownerId: string, accountId?: string) {
    const owner = new Types.ObjectId(ownerId);
    if (accountId && isValidObjectId(accountId)) {
      const preferred = await this.accounts
        .findOne({
          _id: accountId,
          ownerId: owner,
          platform: 'MT5',
          connectionStatus: 'CONNECTED',
          terminalId: { $exists: true, $ne: null },
        })
        .exec();
      if (preferred) return preferred;
    }
    return this.accounts
      .findOne({
        ownerId: owner,
        platform: 'MT5',
        connectionStatus: 'CONNECTED',
        terminalId: { $exists: true, $ne: null },
      })
      .exec();
  }

  private async requireConnectedAccount(ownerId: string, accountId: string) {
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts.findOne({
      _id: accountId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!account) throw new NotFoundException('Broker account not found.');
    if (account.platform !== 'MT5') {
      throw new BadRequestException('Strategy lab requires a connected MT5 account.');
    }
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      throw new ConflictException('Connect the broker account before running strategy tests.');
    }
    return account;
  }

  private toPublicProfile(profile: StrategyProfileDocument) {
    return {
      id: profile.id,
      name: profile.name,
      strategyId: profile.strategyId,
      symbol: profile.symbol,
      volume: profile.volume,
      timeframe: profile.timeframe,
      params: profile.params,
      accountId: profile.accountId ? String(profile.accountId) : undefined,
      createdAt: profile.get('createdAt'),
      updatedAt: profile.get('updatedAt'),
    };
  }

  private isDuplicateKey(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
  }
}
