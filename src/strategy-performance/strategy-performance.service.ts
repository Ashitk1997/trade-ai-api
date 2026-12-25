import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { resolveBrokerSymbol } from '../brokers/broker-symbol.util';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { Backtest, BacktestTrades, itemsOf } from '../india/backtest/backtest.schema';
import { UpstoxIndex } from '../india/backtest/upstox-index';
import { UNDERLYINGS } from '../india/broker/broker.types';
import { INDIA_CONNECTION } from '../india/india-database.module';
import { istClock } from '../india/market/session';
import { findStrategy, settingsProblem, STRATEGIES } from '../india/strategy/strategy.registry';
import { processHasRole } from '../modules/platform/process-roles';
import { StrategiesService } from '../strategies/strategies.service';
import type { PriceBar } from '../strategies/strategy.types';
import { User } from '../users/user.schema';
import { DASHBOARD_ONLY, ENGINE_DAYS, ENGINE_STRATEGY_IDS, ENGINE_SYMBOL, ENGINE_VERSION, engineRow, engineRun } from './forex-engine-performance';
import { FOREX_SYMBOLS, FOREX_TIMEFRAME, FOREX_VERSION, forexRows, YEAR_OF_HOURS } from './forex-performance';
import { ForexPerformanceRow, StrategyPerformance } from './strategy-performance.schema';

/** Owner of the daily India backtest. Not a user id, so it never shows in anyone's backtest list. */
export const PERFORMANCE_OWNER = 'system:strategy-performance';
const LOTS = 2;
const CHECK_MS = 15 * 60_000;
const FOREX_EVERY_MS = 20 * 3_600_000;
const KEEP_RUNS = 3;
const RUNS_A_DAY = 3;
const DAY_MS = 86_400_000;
/** One strategy backtest may not hold the worker longer than this. */
const ENGINE_RUN_MS = 5 * 60_000;

const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export interface IndiaPerformanceRow {
  strategyId: string; name: string; side: string; underlying: string; timeframe: number;
  trades: number; wins: number; winRate: number; profitFactor: number | null;
  netPoints: number; maxDrawdownPoints: number;
  /** Estimated rupees for 2 lots after charges, when the lot size is known. */
  estimateInr?: number; lotSize?: number;
}

/**
 * Strategy results for the dashboard and the website: what each strategy did in a backtest over the last year.
 * India: a daily backtest of every strategy on every index, run by the India worker like a customer's backtest.
 * Forex: every candlestick strategy on hourly candles from the owner's MT5 account (a paper account first), and
 * the backtest strategies on gold over three months, run like a customer's backtest on the same account.
 */
@Injectable()
export class StrategyPerformanceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StrategyPerformanceService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @InjectModel(StrategyPerformance.name) private readonly snapshots: Model<StrategyPerformance>,
    @InjectModel(Backtest.name, INDIA_CONNECTION) private readonly backtests: Model<Backtest>,
    @InjectModel(BacktestTrades.name, INDIA_CONNECTION) private readonly backtestTrades: Model<BacktestTrades>,
    private readonly upstox: UpstoxIndex,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
    private readonly strategies: StrategiesService,
  ) {}

  onModuleInit() {
    if (!processHasRole('signal-worker') || process.env.JEST_WORKER_ID) return;
    this.timer = setInterval(() => void this.tick(), CHECK_MS);
    this.timer.unref();
    setTimeout(() => void this.tick(), 30_000).unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.queueIndia(now).catch((error) => this.logger.warn(`India performance: ${String(error)}`));
      await this.refreshForex(now).catch((error) => this.logger.warn(`Forex performance: ${String(error)}`));
      await this.refreshForexEngine(now).catch((error) => this.logger.warn(`Forex strategy performance: ${String(error)}`));
    } finally {
      this.running = false;
    }
  }

  /**
   * Once a day: the year up to yesterday. A run that failed (for example stopped by a restart) is tried again the
   * same day, up to three runs a day; after that the next day.
   */
  async queueIndia(now = Date.now()): Promise<boolean> {
    if (!this.upstox.configured()) return false;
    const today = istClock(now / 1000).day;
    const dayOf = (run: unknown) => istClock(((run as { createdAt?: Date }).createdAt ?? new Date(0)).getTime() / 1000).day;
    const recent = await this.backtests.find({ ownerId: PERFORMANCE_OWNER }).sort({ createdAt: -1 }).limit(RUNS_A_DAY)
      .select('status createdAt').lean().exec();
    const todays = recent.filter((run) => dayOf(run) === today);
    if (todays.length && (todays[0].status !== 'FAILED' || todays.length >= RUNS_A_DAY)) return false;
    const items = STRATEGIES.flatMap((strategy) => {
      const timeframes = strategy.timeframes ?? [15];
      const timeframe = timeframes.some((tf) => tf === 15) ? 15 : timeframes[0];
      // Rupees are an estimate for the same 2 lots everywhere, also for a strategy that trades in threes.
      if (settingsProblem(strategy.id, timeframe, strategy.threeParts ? 3 : LOTS)) return [];
      return UNDERLYINGS.map((underlying) => ({
        strategyId: strategy.id, underlying, timeframe, slBufferPoints: strategy.defaultSlBuffer ?? 0,
      }));
    });
    const to = shiftDay(today, -1);
    try {
      await this.backtests.create({ ownerId: PERFORMANCE_OWNER, items, lots: LOTS, from: shiftDay(to, -364), to, unit: 'POINTS' });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return false; // still running
      throw error;
    }
    const old = await this.backtests.find({ ownerId: PERFORMANCE_OWNER, active: false })
      .sort({ createdAt: -1 }).skip(KEEP_RUNS).select('_id').lean().exec();
    if (old.length) {
      const ids = old.map((row) => String(row._id));
      await this.backtestTrades.deleteMany({ backtestId: { $in: ids } }).exec();
      await this.backtests.deleteMany({ _id: { $in: ids } }).exec();
    }
    return true;
  }

  async refreshForex(now = Date.now()): Promise<boolean> {
    const current = await this.snapshots.findOne({ market: 'FOREX' }).lean().exec();
    const at = (current as { updatedAt?: Date } | null)?.updatedAt?.getTime() ?? 0;
    if (current && current.version === FOREX_VERSION && now - at < FOREX_EVERY_MS) return false;
    const rows: ForexPerformanceRow[] = [];
    let first = Infinity;
    let last = 0;
    const accounts = await this.ownerAccounts();
    if (!accounts.length) throw new Error('The owner has no connected MT5 account to read forex candles from.');
    for (const symbol of FOREX_SYMBOLS) {
      const bars = await this.yearOfHours(symbol, accounts);
      first = Math.min(first, bars[0].time);
      last = Math.max(last, bars[bars.length - 1].time);
      rows.push(...forexRows(symbol, bars));
    }
    const day = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
    await this.snapshots.updateOne(
      { market: 'FOREX' }, { $set: { from: day(first), to: day(last), rows, error: '', version: FOREX_VERSION } }, { upsert: true },
    ).exec();
    return true;
  }

  /**
   * The backtest strategies on gold, each with its own timeframe and default exit, for the three months up to
   * yesterday. Only MT5 candles count: a result the backtest made from public candles is dropped.
   */
  async refreshForexEngine(now = Date.now()): Promise<boolean> {
    const current = await this.snapshots.findOne({ market: 'FOREX_ENGINE' }).lean().exec();
    const at = (current as { updatedAt?: Date } | null)?.updatedAt?.getTime() ?? 0;
    if (current && current.version === ENGINE_VERSION && now - at < FOREX_EVERY_MS) return false;
    const accounts = await this.ownerAccounts();
    if (!accounts.length) throw new Error('The owner has no connected MT5 account to run the strategy backtests on.');
    const to = shiftDay(istClock(now / 1000).day, -1);
    const from = shiftDay(to, -(ENGINE_DAYS - 1));
    const rows: ForexPerformanceRow[] = [];
    const problems: string[] = [];
    for (const strategyId of ENGINE_STRATEGY_IDS) {
      const { exitMode } = engineRun(strategyId);
      for (const account of accounts) {
        try {
          const report = await withTimeout(this.strategies.backtestReport(String(account.ownerId), {
            strategyId, accountId: String(account._id), symbol: resolveBrokerSymbol(ENGINE_SYMBOL, account),
            fromDate: from, toDate: to, exitMode,
          }), ENGINE_RUN_MS);
          if (report.dataHealth.provider !== 'MT5') throw new Error('no MT5 candles');
          rows.push(engineRow(strategyId, report));
          break;
        } catch (error) {
          problems.push(`${strategyId}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    if (!rows.length) throw new Error(problems.slice(0, 3).join('; ') || 'no results');
    if (problems.length) this.logger.warn(`Forex strategy performance, skipped: ${problems.slice(0, 5).join('; ')}`);
    await this.snapshots.updateOne(
      { market: 'FOREX_ENGINE' },
      { $set: { from, to, rows, error: problems.slice(0, 5).join('; ').slice(0, 1000), version: ENGINE_VERSION } },
      { upsert: true },
    ).exec();
    return true;
  }

  /** The owner's (super_admin) connected MT5 accounts, paper (free) accounts first. Only candles are read. */
  private async ownerAccounts() {
    const owners = await this.users.find({ role: 'super_admin' }).select('_id').lean().exec();
    if (!owners.length) return [];
    const rows = await this.accounts.find({
      ownerId: { $in: owners.map((row) => new Types.ObjectId(String(row._id))) },
      platform: 'MT5', connectionStatus: 'CONNECTED', enabled: true, terminalId: { $exists: true, $ne: '' },
    }).select('ownerId platform terminalId tradingMode symbolMap symbolSuffix').lean().exec();
    return rows.sort((a, b) => Number(a.tradingMode !== 'PAPER_TRADING') - Number(b.tradingMode !== 'PAPER_TRADING'));
  }

  /** From the first account that has the symbol. */
  private async yearOfHours(symbol: string, accounts: Awaited<ReturnType<StrategyPerformanceService['ownerAccounts']>>) {
    const problems: string[] = [];
    for (const account of accounts) {
      try {
        const bars: PriceBar[] = await this.connections.priceHistory(account.platform, account.terminalId!, {
          symbol: resolveBrokerSymbol(symbol, account), timeframe: 60, maxBars: YEAR_OF_HOURS,
        });
        if (bars.length >= 500) return bars;
        problems.push(`only ${bars.length} candles`);
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
      }
    }
    throw new Error(`${symbol}: ${problems.join('; ')}`);
  }

  async india() {
    const run = await this.backtests.findOne({ ownerId: PERFORMANCE_OWNER, status: 'DONE' })
      .sort({ createdAt: -1 }).select('-trades -months -items.months').lean().exec();
    if (!run) return null;
    const rows: IndiaPerformanceRow[] = itemsOf(run).filter((item) => item.summary).map((item) => {
      const s = item.summary!;
      const strategy = findStrategy(item.strategyId);
      return {
        strategyId: item.strategyId, name: strategy?.name ?? item.strategyId, side: strategy?.side ?? 'BOTH',
        underlying: item.underlying, timeframe: item.timeframe, trades: s.trades, wins: s.wins, winRate: s.winRate,
        profitFactor: s.profitFactor, netPoints: s.net, maxDrawdownPoints: s.maxDrawdown,
        ...(s.estimate === undefined ? {} : { estimateInr: Math.round(s.estimate) }),
        ...(item.lotSize === undefined ? {} : { lotSize: item.lotSize }),
      };
    });
    return { from: run.from, to: run.to, lots: run.lots, rows };
  }

  /** Candlestick strategies over a year. The outcome counts are for checking only and are not sent. */
  async forex() {
    const doc = await this.snapshots.findOne({ market: 'FOREX' }).lean().exec();
    if (!doc) return null;
    return { from: doc.from, to: doc.to, timeframe: FOREX_TIMEFRAME, rows: doc.rows.map(({ outcomes: _, ...row }) => row) };
  }

  /** Backtest strategies on gold over three months. The website leaves out the dashboard-only ones. */
  async forexEngine(forWebsite = false) {
    const doc = await this.snapshots.findOne({ market: 'FOREX_ENGINE' }).lean().exec();
    if (!doc) return null;
    const rows = forWebsite ? doc.rows.filter((row) => !row.dashboardOnly && !DASHBOARD_ONLY.has(row.strategyId)) : doc.rows;
    return { from: doc.from, to: doc.to, symbol: ENGINE_SYMBOL, rows };
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`took longer than ${ms / 60_000} minutes`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
