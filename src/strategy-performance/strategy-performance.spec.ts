import 'reflect-metadata';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { Backtest, BacktestSchema, BacktestTrades, BacktestTradesSchema } from '../india/backtest/backtest.schema';
import { summarize } from '../india/backtest/report';
import { UpstoxIndex } from '../india/backtest/upstox-index';
import { STRATEGIES } from '../india/strategy/strategy.registry';
import type { PriceBar } from '../strategies/strategy.types';
import { User, UserSchema } from '../users/user.schema';
import type { StrategiesService } from '../strategies/strategies.service';
import { ENGINE_STRATEGY_IDS, engineRow } from './forex-engine-performance';
import { forexRows } from './forex-performance';
import { cellOf, cellsOf, istDayOf, readPeriod, rowInPeriod } from './performance-period';
import { StrategyPerformance, StrategyPerformanceSchema } from './strategy-performance.schema';
import { PERFORMANCE_OWNER, StrategyPerformanceService } from './strategy-performance.service';

jest.setTimeout(120_000);

describe('Strategy performance', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let snapshots: Model<StrategyPerformance>;
  let backtests: Model<Backtest>;
  let trades: Model<BacktestTrades>;
  let service: StrategyPerformanceService;
  const upstox = { configured: () => true };
  let users: Model<User>;
  let accounts: Model<BrokerAccount>;
  const asked: Array<{ terminal: string; symbol: string; timeframe?: number; fromTime?: number }> = [];
  let history: (terminal: string, symbol: string) => PriceBar[] = () => [];
  const connections = {
    priceHistory: async (_platform: string, terminal: string, input: { symbol: string; timeframe: number; fromTime?: number }) => {
      asked.push({ terminal, symbol: input.symbol, timeframe: input.timeframe, fromTime: input.fromTime });
      return history(terminal, input.symbol);
    },
    symbolInfoTick: async () => ({ bid: 1, ask: 1.0001 }),
  };

  type ReportInput = { strategyId: string; accountId: string; symbol: string; fromDate: string; toDate: string; exitMode: string };
  const backtestCalls: Array<{ ownerId: string } & ReportInput> = [];
  /** Report for one call; the default is two closed trades on MT5 candles. */
  let report: (input: ReportInput) => unknown = () => sampleReport('MT5');
  const sampleReport = (provider: string) => ({
    dataHealth: { provider },
    summary: { signals: 2, wins: 1, winRate: 50, profitFactor: 2, netPoints: 5 },
    trades: [
      { time: 200, exit: 'TARGET_1', netPoints: 10 },
      { time: 100, exit: 'STOP_LOSS', netPoints: -5 },
      { time: 300, exit: 'OPEN', netPoints: 0 },
    ],
  });
  const strategies = {
    backtestReport: async (ownerId: string, input: ReportInput) => {
      backtestCalls.push({ ownerId, ...input });
      return report(input);
    },
  };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongo.getUri()).asPromise();
    snapshots = connection.model(StrategyPerformance.name, StrategyPerformanceSchema);
    backtests = connection.model(Backtest.name, BacktestSchema);
    trades = connection.model(BacktestTrades.name, BacktestTradesSchema);
    users = connection.model(User.name, UserSchema);
    accounts = connection.model(BrokerAccount.name, BrokerAccountSchema);
    await Promise.all([snapshots.init(), backtests.init(), trades.init()]);
    service = new StrategyPerformanceService(
      snapshots, backtests, trades, upstox as unknown as UpstoxIndex, users, accounts,
      connections as unknown as MetaRpcConnectionService, strategies as unknown as StrategiesService,
    );
  });

  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all([snapshots.deleteMany({}), backtests.deleteMany({}), trades.deleteMany({})]);
    await Promise.all([users.collection.deleteMany({}), accounts.collection.deleteMany({})]);
    asked.length = 0;
    backtestCalls.length = 0;
    report = () => sampleReport('MT5');
  });

  const at = (iso: string) => Date.parse(iso);

  it('queues one India backtest a day: every strategy on every index, the year up to yesterday', async () => {
    expect(await service.queueIndia(at('2026-12-18T10:00:00+05:30'))).toBe(true);
    expect(await service.queueIndia(at('2026-12-18T15:00:00+05:30'))).toBe(false);
    const run = (await backtests.findOne({ ownerId: PERFORMANCE_OWNER }).lean())!;
    expect(run).toMatchObject({ to: '2026-12-17', from: '2025-12-18', lots: 2, unit: 'POINTS', status: 'QUEUED' });
    expect(run.items).toHaveLength(STRATEGIES.length * 3);
    for (const item of run.items!) {
      const strategy = STRATEGIES.find((one) => one.id === item.strategyId)!;
      expect(strategy.timeframes ?? [1, 5, 15, 60]).toContain(item.timeframe);
    }
    // Still running the next day: nothing new.
    expect(await service.queueIndia(at('2026-12-19T10:00:00+05:30'))).toBe(false);
  });

  it('tries a failed India run again the same day, up to three runs', async () => {
    const day = at('2026-12-18T10:00:00+05:30');
    expect(await service.queueIndia(day)).toBe(true);
    for (let i = 0; i < 2; i += 1) {
      await backtests.updateMany({ ownerId: PERFORMANCE_OWNER }, { $set: { status: 'FAILED', active: false } });
      // Stored with the real clock: move the run onto the test day. Mongoose drops createdAt changes, so the raw collection.
      await backtests.collection.updateMany({ ownerId: PERFORMANCE_OWNER }, { $set: { createdAt: new Date(day) } });
      expect(await service.queueIndia(day + 60_000)).toBe(true);
    }
    await backtests.collection.updateMany({ ownerId: PERFORMANCE_OWNER }, { $set: { status: 'FAILED', active: false, createdAt: new Date(day) } });
    expect(await service.queueIndia(day + 120_000)).toBe(false);
    expect(await backtests.countDocuments({ ownerId: PERFORMANCE_OWNER })).toBe(3);
  });

  it('keeps the last three finished runs', async () => {
    for (let i = 0; i < 5; i += 1) {
      await backtests.create({
        ownerId: PERFORMANCE_OWNER, items: [], lots: 2, from: '2025-01-01', to: '2025-12-31', unit: 'POINTS',
        status: 'DONE', active: false,
      });
    }
    // The finished runs were made today (real clock), so ask on a later day.
    expect(await service.queueIndia(Date.now() + 2 * 86_400_000)).toBe(true);
    expect(await backtests.countDocuments({ ownerId: PERFORMANCE_OWNER })).toBe(4);
  });

  it('reads the newest finished India run', async () => {
    const summary = {
      setups: 50, trades: 40, noData: 0, wins: 22, target1Hits: 0, exits: {}, winRate: 55, gross: 300, charges: 0, net: 300,
      profitFactor: 1.6, maxDrawdown: 120, estimate: 45_210.4,
    };
    await backtests.create({
      ownerId: PERFORMANCE_OWNER, lots: 2, from: '2025-12-18', to: '2026-12-17', unit: 'POINTS', status: 'DONE', active: false,
      items: [{ strategyId: 'HAMMER', underlying: 'NIFTY', timeframe: 15, slBufferPoints: 0, lotSize: 65, summary }],
    });
    await backtests.create({ ownerId: 'someone', lots: 2, from: '2025-12-18', to: '2026-12-17', unit: 'POINTS', status: 'DONE', active: false, items: [] });
    const india = (await service.india())!;
    expect(india.rows).toEqual([expect.objectContaining({
      strategyId: 'HAMMER', name: 'Hammer', underlying: 'NIFTY', trades: 40, winRate: 55, netPoints: 300, estimateInr: 45_210, lotSize: 65,
    })]);
  });

  it('India results over chosen dates, from the trades of the newest finished run', async () => {
    const trade = (day: string, points: number, estimate: number) => ({
      side: 'BUY', entryAt: at(`${day}T10:00:00+05:30`) / 1000, exitAt: at(`${day}T11:00:00+05:30`) / 1000, points, estimate, exitReason: 'TARGET',
    });
    const list = [trade('2026-11-30', 40, 4000), trade('2026-12-01', -10, -1000), trade('2026-12-02', 25, 2500), trade('2026-12-03', -5, -500)];
    const { summary } = summarize(9, list as never, 0, 'POINTS');
    const item = { underlying: 'NIFTY', timeframe: 15, slBufferPoints: 0, lotSize: 65, summary };
    const run = await backtests.create({
      ownerId: PERFORMANCE_OWNER, lots: 2, from: '2025-12-18', to: '2026-12-17', unit: 'POINTS', status: 'DONE', active: false,
      items: [{ ...item, strategyId: 'HAMMER' }, { ...item, strategyId: 'MORNING_STAR' }],
    });
    await trades.create({ backtestId: String(run._id), item: 0, trades: list as never });
    const some = (await service.india({ from: '2026-12-01', to: '2026-12-02' }))!;
    expect(some).toMatchObject({ from: '2026-12-01', to: '2026-12-02', stored: { from: '2025-12-18', to: '2026-12-17' }, ready: true });
    expect(some.rows[0]).toMatchObject({ strategyId: 'HAMMER', trades: 2, wins: 1, winRate: 50, netPoints: 15, profitFactor: 2.5, maxDrawdownPoints: 10, estimateInr: 1500 });
    expect(some.rows[1]).toMatchObject({ strategyId: 'MORNING_STAR', trades: 0, winRate: 0, netPoints: 0 });
    expect(some).toMatchObject({ cell: 'DAY' });
    expect(some.rows[0].cells).toEqual([['2026-12-01', -10, 1], ['2026-12-02', 25, 1]]);
    // The whole year is the stored result.
    const all = (await service.india({ from: '2025-01-01', to: '2027-01-01' }))!;
    expect(all).toMatchObject({ from: '2025-12-18', to: '2026-12-17' });
    const { cells, ...whole } = all.rows[0];
    expect(whole).toEqual((await service.india())!.rows[0]);
    // Weeks from Monday: 30 November and all of these days are one week.
    expect(all.cell).toBe('WEEK');
    expect(cells).toEqual([['2026-11-30', 50, 4]]);
  });

  const zigzag = () => {
    // A falling then rising zig-zag, enough candles for the patterns to appear.
    const bars: PriceBar[] = [];
    let price = 2000;
    for (let i = 0; i < 2000; i += 1) {
      const step = Math.sin(i / 7) * 3 + (i % 11 === 0 ? -6 : 0) + (i % 13 === 0 ? 6 : 0);
      const open = price;
      const close = price + step;
      bars.push({ time: 1_700_000_000 + i * 3600, open, close, high: Math.max(open, close) + 1.5, low: Math.min(open, close) - 1.5 });
      price = close;
    }
    return bars;
  };

  it('forex: candles from the owner\'s MT5, a paper account first, with the broker\'s symbol names', async () => {
    const owner = new Types.ObjectId();
    const customer = new Types.ObjectId();
    await users.collection.insertMany([{ _id: owner, role: 'super_admin' }, { _id: customer, role: 'user' }]);
    const account = (ownerId: Types.ObjectId, terminalId: string, tradingMode: string, extra = {}) => ({
      ownerId, platform: 'MT5', serverName: 'Demo', accountLogin: terminalId, terminalId, tradingMode,
      connectionStatus: 'CONNECTED', enabled: true, ...extra,
    });
    await accounts.collection.insertMany([
      account(owner, 'live-1', 'LIVE'),
      account(owner, 'paper-1', 'PAPER_TRADING', { symbolSuffix: 'm' }),
      account(customer, 'customer-1', 'PAPER_TRADING'),
    ]);
    // The paper account has no USDJPY: the live one is asked for it.
    history = (terminal, symbol) => (terminal === 'paper-1' && symbol === 'USDJPYm' ? [] : zigzag());
    expect(await service.refreshForex()).toBe(true);
    expect(asked.some((one) => one.terminal === 'customer-1')).toBe(false);
    // The 15-minute candles are for the realistic result only.
    const hours = asked.filter((one) => one.timeframe !== 15);
    expect(asked.length).toBeGreaterThan(hours.length);
    expect(hours.slice(0, 3).map((one) => `${one.terminal}:${one.symbol}`)).toEqual(['paper-1:XAUUSDm', 'paper-1:EURUSDm', 'paper-1:GBPUSDm']);
    // MT5's own code for one hour (60 is refused), and dates.
    expect(hours.every((one) => one.timeframe === 16385 && one.fromTime! > 0)).toBe(true);
    expect(hours.slice(3).map((one) => one.terminal)).toEqual(['paper-1', 'live-1']);
    const forex = (await service.forex())!;
    expect(forex.rows).toHaveLength(24);
    expect(forex.rows.every((row) => row.realistic)).toBe(true);
    expect(JSON.stringify(forex)).not.toContain('realClosed');
    // Fresh: not read again within the day.
    expect(await service.refreshForex()).toBe(false);
  });

  it('forex: without an owner MT5 account, only the user named in the settings is used', async () => {
    const [owner, named, customer] = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];
    await users.collection.insertMany([{ _id: owner, role: 'super_admin' }, { _id: named, role: 'user' }, { _id: customer, role: 'user' }]);
    await accounts.collection.insertMany([[named, 'named-1'], [customer, 'customer-1']].map(([ownerId, terminalId]) => ({
      ownerId, platform: 'MT5', serverName: 'Demo', accountLogin: terminalId, terminalId, tradingMode: 'PAPER_TRADING', connectionStatus: 'CONNECTED', enabled: true,
    })));
    history = () => zigzag();
    await expect(service.refreshForex()).rejects.toThrow('no connected MT5 account');
    process.env.STRATEGY_PERFORMANCE_USER_ID = String(named);
    try {
      expect(await service.refreshForex()).toBe(true);
    } finally {
      delete process.env.STRATEGY_PERFORMANCE_USER_ID;
    }
    expect(new Set(asked.map((one) => one.terminal))).toEqual(new Set(['named-1']));
  });

  it('forex: without an owner MT5 account nothing is stored', async () => {
    await expect(service.refreshForex()).rejects.toThrow('no connected MT5 account');
    expect(await service.forex()).toBeNull();
  });

  it('forex: one row per candlestick strategy, in pips', () => {
    const rows = forexRows('XAUUSD', zigzag());
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row.symbol).toBe('XAUUSD');
      expect(row.winRate).toBeGreaterThanOrEqual(0);
      expect(row.winRate).toBeLessThanOrEqual(100);
      expect(row.wins).toBeLessThanOrEqual(row.trades);
    }
  });

  it('forex strategies: each backtest strategy on gold for three months, on the owner\'s paper account', async () => {
    const owner = new Types.ObjectId();
    await users.collection.insertOne({ _id: owner, role: 'super_admin' });
    const inserted = await accounts.collection.insertMany([
      { ownerId: owner, platform: 'MT5', serverName: 'Demo', accountLogin: 'live-1', terminalId: 'live-1', tradingMode: 'LIVE', connectionStatus: 'CONNECTED', enabled: true },
      { ownerId: owner, platform: 'MT5', serverName: 'Demo', accountLogin: 'paper-1', terminalId: 'paper-1', tradingMode: 'PAPER_TRADING', symbolSuffix: 'm', connectionStatus: 'CONNECTED', enabled: true },
    ]);
    const paperId = String(inserted.insertedIds[1]);
    // Made from public candles on the paper account, so that result is dropped and the live account is tried.
    report = (input) => (input.strategyId === 'EMA_CROSS' && input.accountId === paperId ? sampleReport('public') : sampleReport('MT5'));
    expect(await service.refreshForexEngine(at('2026-12-18T10:00:00+05:30'))).toBe(true);
    const paperCalls = backtestCalls.filter((call) => call.accountId === paperId);
    expect(paperCalls).toHaveLength(ENGINE_STRATEGY_IDS.length);
    expect(paperCalls[0]).toMatchObject({ ownerId: String(owner), symbol: 'XAUUSDm', fromDate: '2026-09-18', toDate: '2026-12-17' });
    expect(backtestCalls.find((call) => call.strategyId === 'PDH_PDL_FVG_FIB')!.exitMode).toBe('TP2');
    expect(backtestCalls.filter((call) => call.strategyId === 'EMA_CROSS')).toHaveLength(2);

    const dashboard = (await service.forexEngine())!;
    expect(dashboard).toMatchObject({ from: '2026-09-18', to: '2026-12-17', symbol: 'XAUUSD' });
    expect(dashboard.rows).toHaveLength(ENGINE_STRATEGY_IDS.length);
    const website = (await service.forexEngine(true))!;
    expect(website.rows.map((row) => row.strategyId)).not.toEqual(expect.arrayContaining(['PDH_PDL_BREAKOUT_FVG']));
    expect(website.rows.map((row) => row.strategyId)).not.toEqual(expect.arrayContaining(['SMC_GOLD_CHALLENGE']));
    expect(website.rows.map((row) => row.strategyId)).not.toEqual(expect.arrayContaining(['ICHIMOKU_CLOUD']));
    expect(website.rows.map((row) => row.strategyId)).not.toEqual(expect.arrayContaining(['GOLD_EMA_40_75']));
    expect(website.rows).toHaveLength(ENGINE_STRATEGY_IDS.length - 4);
    // The single trades stay in the database.
    expect(JSON.stringify([dashboard, website])).not.toContain('closed');
    // Fresh: not run again within the day.
    expect(await service.refreshForexEngine(at('2026-12-18T15:00:00+05:30'))).toBe(false);
  });

  it('results over chosen dates: only trades entered on those days; the whole period gives the stored result', async () => {
    const DAY = 86_400;
    const start = at('2026-12-01T00:00:00+05:30') / 1000;
    const row = engineRow('GOLD_SCALP', {
      summary: { signals: 4, wins: 2, winRate: 50, profitFactor: 1.5, netPoints: 5 },
      trades: [
        { time: start + 2 * DAY - 1, exit: 'TARGET_1', netPoints: 5 },
        { time: start + DAY, exit: 'STOP_LOSS', netPoints: -8 },
        { time: start + DAY - 1, exit: 'TARGET_1', netPoints: 10 },
        { time: start + 2 * DAY, exit: 'STOP_LOSS', netPoints: -2 },
      ],
    } as never);
    const { closed: _closed, ...stored } = row;
    expect(rowInPeriod(row, { from: '2026-12-01', to: '2026-12-31' })).toEqual(stored);
    expect(rowInPeriod(row, { from: '2026-12-02', to: '2026-12-02' })).toMatchObject({ trades: 2, wins: 1, winRate: 50, netPips: -30, profitFactor: 0.63, maxDrawdownPips: 80 });
    expect(rowInPeriod(row, { from: '2026-11-01', to: '2026-11-30' })).toMatchObject({ trades: 0, wins: 0, winRate: 0, netPips: 0, profitFactor: null });

    await snapshots.create({ market: 'FOREX_ENGINE', from: '2026-12-01', to: '2026-12-10', rows: [row], version: 3 });
    const asked = (await service.forexEngine(false, { from: '2026-11-20', to: '2026-12-01' }))!;
    expect(asked).toMatchObject({ from: '2026-12-01', to: '2026-12-01', ready: true, stored: { from: '2026-12-01', to: '2026-12-10' }, rows: [{ trades: 1, netPips: 100 }] });
    expect(JSON.stringify(asked)).not.toContain('closed');
    // Stored by an older version, without trades: the whole period comes back and says so.
    await snapshots.updateOne({ market: 'FOREX_ENGINE' }, { $set: { rows: [stored] } });
    expect(await service.forexEngine(false, { from: '2026-12-02', to: '2026-12-02' })).toMatchObject({ ready: false, from: '2026-12-01', to: '2026-12-10', rows: [{ trades: 4 }] });
  });

  it('realistic result: beside the original one, over the chosen dates too', () => {
    const start = at('2026-12-01T12:00:00+05:30') / 1000;
    const real = (netPoints: number, exit = 'STOP_LOSS') => ({ exit, exitPrice: 1, netPoints, pnlUsd: netPoints, pnlInr: 0 });
    const row = engineRow('GOLD_SCALP', {
      summary: { signals: 2, wins: 2, winRate: 100, profitFactor: null, netPoints: 15, realistic: {} },
      trades: [
        { time: start + 86_400, exit: 'TARGET_1', netPoints: 5, realistic: real(-4) },
        { time: start, exit: 'TARGET_1', netPoints: 10, realistic: real(2, 'TARGET') },
        { time: start + 90_000, exit: 'OPEN', netPoints: 0, realistic: real(1, 'OPEN') },
      ],
    } as never);
    expect(row).toMatchObject({ trades: 2, winRate: 100, netPips: 150, realistic: { trades: 2, wins: 1, winRate: 50, netPips: -20, profitFactor: 0.5 } });
    expect(rowInPeriod(row, { from: '2026-12-01', to: '2026-12-01' })).toMatchObject({ trades: 1, netPips: 100, realistic: { trades: 1, netPips: 20 } });
    expect(engineRow('GOLD_SCALP', sampleReport('MT5') as never).realistic).toBeUndefined();
  });

  it('candlestick results over the whole period are the stored ones', () => {
    for (const row of forexRows('XAUUSD', zigzag())) {
      const { closed, realClosed, ...stored } = row;
      expect(realClosed!.length).toBeLessThanOrEqual(row.trades);
      expect(closed).toHaveLength(row.trades);
      const all = rowInPeriod(row, { from: '2000-01-01', to: '2100-01-01' });
      expect(all).toMatchObject({ trades: stored.trades, wins: stored.wins, winRate: stored.winRate, profitFactor: stored.profitFactor });
      expect(all.netPips).toBeCloseTo(stored.netPips, 0);
      expect(all.maxDrawdownPips).toBeCloseTo(stored.maxDrawdownPips, 0);
    }
  });

  it('days up to a month, then weeks that begin on Monday; the cells add up to the result', () => {
    expect(cellOf({ from: '2026-12-01', to: '2026-12-30' })).toBe('DAY');
    expect(cellOf({ from: '2026-10-01', to: '2026-12-30' })).toBe('WEEK');
    const time = (iso: string) => at(iso) / 1000;
    // Sunday 23:59 in India is still the week before.
    const list = [[time('2026-12-06T23:59:00+05:30'), 5], [time('2026-12-07T00:00:00+05:30'), -3], [time('2026-12-13T12:00:00+05:30'), 1]] as const;
    expect(cellsOf(list, 'WEEK')).toEqual([['2026-11-30', 5, 1], ['2026-12-07', -2, 2]]);
    for (const row of forexRows('XAUUSD', zigzag())) {
      const cells = cellsOf(row.closed!, 'WEEK');
      expect(cells.reduce((sum, [, , count]) => sum + count, 0)).toBe(row.trades);
      expect(cells.reduce((sum, [, net]) => sum + net, 0)).toBeCloseTo(row.netPips, 0);
    }
  });

  it('dates: IST days, both needed, the start first', () => {
    expect(istDayOf(at('2026-12-01T23:59:59+05:30') / 1000)).toBe('2026-12-01');
    expect(readPeriod('2026-12-01', '2026-12-01')).toEqual({ from: '2026-12-01', to: '2026-12-01' });
    for (const [from, to] of [['2026-12-02', '2026-12-01'], ['2026-12-01', undefined], ['2026-13-01', '2026-13-02'], ['x', 'y']]) expect(readPeriod(from, to)).toBeNull();
  });

  it('strategy cards: the year of every strategy, gold with three months until its year is there', async () => {
    const time = at('2026-12-10T12:00:00+05:30') / 1000;
    const row = (strategyId: string, netPips: number) => ({
      strategyId, name: strategyId, side: 'BOTH', symbol: 'XAUUSD', timeframe: 'H1', trades: 4, wins: 2, winRate: 50, profitFactor: 2,
      netPips, maxDrawdownPips: 5, closed: [[time, 1]],
    } as never);
    await snapshots.create({ market: 'FOREX_ENGINE', from: '2026-09-18', to: '2026-12-17', rows: [row('GOLD_SCALP', 50), row('EMA_CROSS', 20)], version: 3 });
    await snapshots.create({ market: 'FOREX_ENGINE_YEAR', from: '2025-12-18', to: '2026-12-17', rows: [row('GOLD_SCALP', 300)], version: 3 });
    const rows = await service.year();
    expect(rows).toHaveLength(2);
    // 300 pips = 30 points of gold = $30 for 0.01 lot. The first trade tells from when there were candles.
    expect(rows[0]).toMatchObject({ strategyId: 'GOLD_SCALP', market: 'XAUUSD', net: 300, unit: 'pips', money: 30, currency: 'USD', from: '2026-12-10', to: '2026-12-17' });
    expect(rows[1]).toMatchObject({ strategyId: 'EMA_CROSS', net: 20 });
    expect(JSON.stringify(rows)).not.toContain('closed');
  });

  it('forex strategies: a strategy that fails on every account is left out, the rest are kept', async () => {
    const owner = new Types.ObjectId();
    await users.collection.insertOne({ _id: owner, role: 'super_admin' });
    await accounts.collection.insertOne({ ownerId: owner, platform: 'MT5', serverName: 'Demo', accountLogin: 'p', terminalId: 'p', tradingMode: 'PAPER_TRADING', connectionStatus: 'CONNECTED', enabled: true });
    report = (input) => {
      if (input.strategyId === 'XAUUSD_MRPC_SCALP') throw new Error('no M1 history');
      return sampleReport('MT5');
    };
    expect(await service.refreshForexEngine()).toBe(true);
    const rows = (await service.forexEngine())!.rows;
    expect(rows).toHaveLength(ENGINE_STRATEGY_IDS.length - 1);
    expect(rows.some((row) => row.strategyId === 'XAUUSD_MRPC_SCALP')).toBe(false);
  });

  it('forex strategies: report to row in pips, drawdown in time order, open trades left out', () => {
    const row = engineRow('GOLD_SCALP', sampleReport('MT5') as never);
    // Gold pip = 0.1, so 5 points net is 50 pips. In time order the -5 trade comes first: 5 points (50 pips) down from the start.
    expect(row).toMatchObject({ side: 'BOTH', symbol: 'XAUUSD', trades: 2, wins: 1, winRate: 50, profitFactor: 2, netPips: 50, maxDrawdownPips: 50 });
    expect(row.timeframe).toBe('H4');
    expect(engineRow('SMC_GOLD_CHALLENGE', sampleReport('MT5') as never).dashboardOnly).toBe(true);
  });
});
