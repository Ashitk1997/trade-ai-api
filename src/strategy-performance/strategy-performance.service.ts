import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { resolveBrokerSymbol } from '../brokers/broker-symbol.util';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { Backtest, BacktestTrades, itemsOf } from '../india/backtest/backtest.schema';
import { type BacktestTrade, summarize } from '../india/backtest/report';
import { UpstoxIndex } from '../india/backtest/upstox-index';
import { UNDERLYINGS } from '../india/broker/broker.types';
import { INDIA_CONNECTION } from '../india/india-database.module';
import { istClock } from '../india/market/session';
import { findStrategy, settingsProblem, STRATEGIES } from '../india/strategy/strategy.registry';
import { processHasRole } from '../modules/platform/process-roles';
import { StrategiesService } from '../strategies/strategies.service';
import { isGold } from '../strategies/realistic-exit';
import { MT5_TF } from '../strategies/mt5-timeframes';
import type { PriceBar } from '../strategies/strategy.types';
import { User } from '../users/user.schema';
import { getPipSize } from '../candlestick-strategies/core/pip-calculation.util';
import { pointsToUsd } from '../strategies/points-to-usd.util';
import { DASHBOARD_ONLY, ENGINE_DAYS, ENGINE_STRATEGY_IDS, ENGINE_SYMBOL, ENGINE_VERSION, engineRow, engineRun } from './forex-engine-performance';
import { FOREX_SYMBOLS, FOREX_TIMEFRAME, FOREX_VERSION, forexRows, YEAR_OF_HOURS } from './forex-performance';
import { cellOf, cellsOf, Period, setInPeriod, within } from './performance-period';
import { ForexPerformanceRow, PeriodCell, StrategyPerformance } from './strategy-performance.schema';

/** Owner of the daily India backtest. Not a user id, so it never shows in anyone's backtest list. */
export const PERFORMANCE_OWNER = 'system:strategy-performance';
const LOTS = 2;
const CHECK_MS = 15 * 60_000;
const FOREX_EVERY_MS = 20 * 3_600_000;
/** The year of the gold strategies changes slowly and takes long: once a week. */
const YEAR_DAYS = 365;
const YEAR_EVERY_MS = 7 * 24 * 3_600_000;
const KEEP_RUNS = 3;
const RUNS_A_DAY = 3;
const DAY_MS = 86_400_000;
/** One strategy backtest may not hold the worker longer than this. */
const ENGINE_RUN_MS = 5 * 60_000;

const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Yen in a dollar, to show USDJPY pips as dollars. The strategies' trades keep no price; the exact rate changes little. */
const ABOUT_USDJPY = 150;

/** One line of the results on a strategy card (All strategies). */
export interface YearResult {
  strategyId: string;
  /** Index or symbol. */
  market: string;
  timeframe: string;
  /** Days covered; `from` is later when the broker has no older candles for the timeframe. */
  from: string;
  to: string;
  trades: number;
  winRate: number;
  profitFactor: number | null;
  net: number;
  maxDrawdown: number;
  unit: 'points' | 'pips';
  /** Rupees for 2 lots after charges (estimate), or dollars for 0.01 lot. */
  money?: number;
  currency: 'INR' | 'USD';
  /** The same trades followed on smaller candles, after the spread. Forex only. */
  realistic?: { trades: number; winRate: number; net: number; money?: number };
}

export interface IndiaPerformanceRow {
  strategyId: string; name: string; side: string; underlying: string; timeframe: number;
  trades: number; wins: number; winRate: number; profitFactor: number | null;
  netPoints: number; maxDrawdownPoints: number;
  /** Estimated rupees for 2 lots after charges, when the lot size is known. */
  estimateInr?: number; lotSize?: number;
  /** Only when dates were asked: index points per day or week. */
  cells?: PeriodCell[];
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
      await this.refreshForexYear(now).catch((error) => this.logger.warn(`Forex strategy year: ${String(error)}`));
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
      // Rupees are an estimate for the same 2 lots everywhere.
      if (settingsProblem(strategy.id, timeframe, LOTS)) return [];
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
      const small = await this.quarterHours(symbol, accounts, bars[0].time);
      rows.push(...forexRows(symbol, bars, small.bars.length ? [{ periodSec: 900, bars: small.bars }] : [], small.spread));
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
  refreshForexEngine(now = Date.now()): Promise<boolean> {
    return this.runEngine('FOREX_ENGINE', ENGINE_DAYS, FOREX_EVERY_MS, now);
  }

  /** The same over a year, for the results shown on the strategy cards (All strategies). */
  refreshForexYear(now = Date.now()): Promise<boolean> {
    return this.runEngine('FOREX_ENGINE_YEAR', YEAR_DAYS, YEAR_EVERY_MS, now);
  }

  private async runEngine(market: string, days: number, everyMs: number, now: number): Promise<boolean> {
    const current = await this.snapshots.findOne({ market }).lean().exec();
    const at = (current as { updatedAt?: Date } | null)?.updatedAt?.getTime() ?? 0;
    if (current && current.version === ENGINE_VERSION && now - at < everyMs) return false;
    const accounts = await this.ownerAccounts();
    if (!accounts.length) throw new Error('The owner has no connected MT5 account to run the strategy backtests on (see STRATEGY_PERFORMANCE_USER_ID).');
    const to = shiftDay(istClock(now / 1000).day, -1);
    const from = shiftDay(to, -(days - 1));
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
      { market },
      { $set: { from, to, rows, error: problems.slice(0, 5).join('; ').slice(0, 1000), version: ENGINE_VERSION } },
      { upsert: true },
    ).exec();
    return true;
  }

  /**
   * The owner's (super_admin) connected MT5 accounts, paper (free) accounts first. Only candles are read.
   * When there is none, those of the user named in STRATEGY_PERFORMANCE_USER_ID; never another customer's.
   */
  private async ownerAccounts() {
    const owners = await this.users.find({ role: 'super_admin' }).select('_id').lean().exec();
    const own = await this.connectedAccounts(owners.map((row) => String(row._id)));
    const named = process.env.STRATEGY_PERFORMANCE_USER_ID?.trim() ?? '';
    return own.length || !Types.ObjectId.isValid(named) ? own : this.connectedAccounts([named]);
  }

  private async connectedAccounts(ownerIds: string[]) {
    if (!ownerIds.length) return [];
    const rows = await this.accounts.find({
      ownerId: { $in: ownerIds.map((id) => new Types.ObjectId(id)) },
      platform: 'MT5', connectionStatus: 'CONNECTED', enabled: true, terminalId: { $exists: true, $ne: '' },
    }).select('ownerId platform terminalId tradingMode symbolMap symbolSuffix').lean().exec();
    return rows.sort((a, b) => Number(a.tradingMode !== 'PAPER_TRADING') - Number(b.tradingMode !== 'PAPER_TRADING'));
  }

  /** 15-minute candles over the year and the spread now, for the realistic result; empty when the broker does not give them. */
  private async quarterHours(symbol: string, accounts: Awaited<ReturnType<StrategyPerformanceService['ownerAccounts']>>, fromTime: number) {
    for (const account of accounts) {
      try {
        const name = resolveBrokerSymbol(symbol, account);
        const [bars, tick] = await Promise.all([
          this.connections.priceHistory(account.platform, account.terminalId!, {
            symbol: name, timeframe: 15, maxBars: 20_000, fromTime, toTime: Math.floor(Date.now() / 1000) + 86_400, pageSize: 5_000,
          }),
          // Gold pays a fixed spread.
          isGold(symbol) ? undefined : this.connections.symbolInfoTick(account.platform, account.terminalId!, name),
        ]);
        return { bars, spread: tick ? Math.max(0, tick.ask - tick.bid) : 0 };
      } catch (error) {
        this.logger.warn(`${symbol}: no 15-minute candles for the realistic result (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    return { bars: [] as PriceBar[], spread: 0 };
  }

  /** From the first account that has the symbol. */
  private async yearOfHours(symbol: string, accounts: Awaited<ReturnType<StrategyPerformanceService['ownerAccounts']>>) {
    const problems: string[] = [];
    // With dates, or MT5 gives only the newest few hundred candles. A day ahead: candle times are broker time.
    const now = Math.floor(Date.now() / 1000);
    for (const account of accounts) {
      try {
        const bars: PriceBar[] = await this.connections.priceHistory(account.platform, account.terminalId!, {
          symbol: resolveBrokerSymbol(symbol, account), timeframe: MT5_TF.H1, maxBars: YEAR_OF_HOURS,
          fromTime: now - 366 * 86_400, toTime: now + 86_400,
        });
        if (bars.length >= 500) return bars;
        problems.push(`only ${bars.length} candles`);
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
      }
    }
    throw new Error(`${symbol}: ${problems.join('; ')}`);
  }

  /** Every India strategy on every index over the backtest year, or over the asked part of it (by the IST day of the entry). */
  async india(period?: Period | null) {
    const run = await this.backtests.findOne({ ownerId: PERFORMANCE_OWNER, status: 'DONE' })
      .sort({ createdAt: -1 }).select('-trades -months -items.months').lean().exec();
    if (!run) return null;
    const stored = { from: run.from, to: run.to };
    const days = period ? within(period, stored) : stored;
    const trades = period ? await this.indiaTrades(String(run._id), days) : null;
    const rows: IndiaPerformanceRow[] = itemsOf(run).map((item, i) => ({ item, i })).filter(({ item }) => item.summary).map(({ item, i }) => {
      const s = trades ? summarize(0, trades.get(i) ?? [], 0, 'POINTS').summary : item.summary!;
      const strategy = findStrategy(item.strategyId);
      return {
        strategyId: item.strategyId, name: strategy?.name ?? item.strategyId, side: strategy?.side ?? 'BOTH',
        underlying: item.underlying, timeframe: item.timeframe, trades: s.trades, wins: s.wins, winRate: s.winRate,
        profitFactor: s.profitFactor, netPoints: s.net, maxDrawdownPoints: s.maxDrawdown,
        ...(s.estimate === undefined ? {} : { estimateInr: Math.round(s.estimate) }),
        ...(item.lotSize === undefined ? {} : { lotSize: item.lotSize }),
        ...(trades ? { cells: cellsOf((trades.get(i) ?? []).map((trade) => [trade.entryAt, trade.points] as const), cellOf(days)) } : {}),
      };
    });
    return { ...days, lots: run.lots, rows, ...(period ? { stored, ready: true, cell: cellOf(days) } : {}) };
  }

  /** The trades entered on these days, by item, with only the fields a summary needs. */
  private async indiaTrades(backtestId: string, { from, to }: Period) {
    const start = Date.parse(`${from}T00:00:00+05:30`) / 1000;
    const end = Date.parse(`${to}T00:00:00+05:30`) / 1000 + 86_400;
    const docs = await this.backtestTrades.aggregate<{ item: number; trades: BacktestTrade[] }>([
      { $match: { backtestId } },
      { $project: { item: 1, trades: { $map: {
        input: { $filter: { input: '$trades', as: 't', cond: { $and: [{ $gte: ['$$t.entryAt', start] }, { $lt: ['$$t.entryAt', end] }] } } },
        as: 't', in: { entryAt: '$$t.entryAt', exitAt: '$$t.exitAt', points: '$$t.points', estimate: '$$t.estimate', exitReason: '$$t.exitReason' },
      } } } },
    ]).exec();
    return new Map(docs.map((doc) => [doc.item, doc.trades]));
  }

  /** The stored set, over `period` when given. The single trades and the outcome counts are for calculating and checking only. */
  private async stored(market: string, period?: Period | null) {
    const doc = await this.snapshots.findOne({ market }).select(period ? '' : '-rows.closed -rows.realClosed').lean().exec();
    if (!doc) return null;
    const set = period ? setInPeriod(doc, period) : { from: doc.from, to: doc.to, rows: doc.rows };
    return { ...set, rows: set.rows.map(({ outcomes: _outcomes, closed: _closed, realClosed: _realClosed, ...row }) => row) };
  }

  /** Candlestick strategies over a year, or over the asked part of it. */
  async forex(period?: Period | null) {
    const set = await this.stored('FOREX', period);
    return set && { ...set, timeframe: FOREX_TIMEFRAME };
  }

  /** Backtest strategies on gold over three months, or the asked part. The website leaves out the dashboard-only ones. */
  async forexEngine(forWebsite = false, period?: Period | null) {
    const set = await this.stored('FOREX_ENGINE', period);
    if (!set) return null;
    const rows = forWebsite ? set.rows.filter((row) => !row.dashboardOnly && !DASHBOARD_ONLY.has(row.strategyId)) : set.rows;
    return { ...set, symbol: ENGINE_SYMBOL, rows };
  }

  /** One year of every strategy, for its card under All strategies. Gold strategies show three months until their year is there. */
  async year(): Promise<YearResult[]> {
    const [india, candles, goldYear, gold] = await Promise.all([
      this.india(),
      this.snapshots.findOne({ market: 'FOREX' }).lean().exec(),
      this.snapshots.findOne({ market: 'FOREX_ENGINE_YEAR' }).lean().exec(),
      this.snapshots.findOne({ market: 'FOREX_ENGINE' }).lean().exec(),
    ]);
    const inYear = new Set(goldYear?.rows.map((row) => row.strategyId));
    const forex = [candles, goldYear, gold && { ...gold, rows: gold.rows.filter((row) => !inYear.has(row.strategyId)) }]
      .flatMap((set) => (set ? set.rows.map((row): YearResult => {
        const first = row.closed?.length ? istClock(Math.min(...row.closed.map(([time]) => time))).day : set.from;
        return {
          strategyId: row.strategyId, market: row.symbol, timeframe: row.timeframe, from: first > set.from ? first : set.from, to: set.to,
          trades: row.trades, winRate: row.winRate, profitFactor: row.profitFactor, net: row.netPips, maxDrawdown: row.maxDrawdownPips,
          unit: 'pips', money: pointsToUsd(row.symbol, row.netPips * getPipSize(row.symbol), 0.01, ABOUT_USDJPY),
          currency: 'USD',
          ...(row.realistic ? { realistic: {
            trades: row.realistic.trades, winRate: row.realistic.winRate, net: row.realistic.netPips,
            money: pointsToUsd(row.symbol, row.realistic.netPips * getPipSize(row.symbol), 0.01, ABOUT_USDJPY),
          } } : {}),
        };
      }) : []));
    return [
      ...(india?.rows ?? []).map((row): YearResult => ({
        strategyId: row.strategyId, market: row.underlying, timeframe: `${row.timeframe}m`, from: india!.from, to: india!.to,
        trades: row.trades, winRate: row.winRate, profitFactor: row.profitFactor, net: row.netPoints, maxDrawdown: row.maxDrawdownPoints,
        unit: 'points', money: row.estimateInr, currency: 'INR',
      })),
      ...forex,
    ];
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`took longer than ${ms / 60_000} minutes`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
