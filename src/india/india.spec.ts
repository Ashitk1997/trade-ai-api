import 'reflect-metadata';
import { INestApplication, INestApplicationContext, Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { ThrottlerModule } from '@nestjs/throttler';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection, Model, Types } from 'mongoose';
import { BillingPlanService } from '../billing/billing-plan.service';
import { BillingService } from '../billing/billing.service';
import { validateEnvironment } from '../config/env.validation';
import { TradingAuditModule } from '../modules/audit/trading-audit.module';
import { StrategyAccessModule } from '../access/strategy-access.module';
import { StrategyAccessService } from '../access/strategy-access.service';
import { PlatformModule } from '../modules/platform/platform.module';
import { BacktestDispatcher } from './backtest/backtest-dispatcher.service';
import { BacktestRunner } from './backtest/backtest-runner.service';
import { UpstoxIndex } from './backtest/upstox-index';
import { groupMinutes, runDay, type Trail } from './backtest/simulate';
import { Backtest, BacktestTrades } from './backtest/backtest.schema';
import { BrokerSettingsService } from './broker/broker-settings';
import { DhanAdapter } from './broker/dhan/dhan.adapter';
import { IndiaAccessService } from './common/india-access.service';
import { EngineService } from './engine/engine.service';
import { BrokerAccount, Deployment, Trade } from './engine/schemas';
import { TokenReminderService } from './engine/token-reminder.service';
import { brokerStop, intoRange, priceRange, toTick } from './engine/live-orders.service';
import { OrderTestResult, OrderTestService } from './engine/order-test.service';
import { TradeAlertService } from './engine/trade-alert.service';
import { INDIA_CONNECTION } from './india-database.module';
import { IndiaWorkerService } from './india-worker.service';
import { IndiaModule } from './india.module';
import { findStrategy, tradingStrategies } from './strategy/strategy.registry';

/** The API module and the worker as two separate apps on one real database. Only Dhan's servers are faked. */
function testApiModule() {
  @Module({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateEnvironment }),
      MongooseModule.forRootAsync({
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({ uri: config.getOrThrow<string>('MONGODB_URI') }),
      }),
      ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1_000 }]),
      PlatformModule,
      StrategyAccessModule,
      TradingAuditModule,
      IndiaModule,
    ],
  })
  class TestApiModule {}
  return TestApiModule;
}

jest.setTimeout(240_000);

// Wednesday 2026-12-16, IST
const ist = (time: string, day = '2026-12-16') => Date.parse(`${day}T${time}+05:30`) / 1000;
const CSV = [
  'EXCH_ID,SEGMENT,SECURITY_ID,INSTRUMENT,UNDERLYING_SYMBOL,DISPLAY_NAME,LOT_SIZE,SM_EXPIRY_DATE,STRIKE_PRICE,OPTION_TYPE',
  'NSE,D,900,OPTIDX,NIFTY,NIFTY 15 DEC 25000 CALL,65.0,2026-12-15,25000.0,CE',
  'NSE,D,101,OPTIDX,NIFTY,NIFTY 22 DEC 25000 CALL,65.0,2026-12-22,25000.0,CE',
  'NSE,D,102,OPTIDX,NIFTY,NIFTY 22 DEC 25050 CALL,65.0,2026-12-22,25050.0,CE',
  'NSE,D,103,OPTIDX,NIFTY,NIFTY 22 DEC 25050 PUT,65.0,2026-12-22,25050.0,PE',
  'NSE,D,999,OPTIDX,NIFTY,NIFTY FAR 25050 CALL,65.0,2099-12-29,25050.0,CE',
  'NSE,D,104,OPTIDX,NIFTY,NIFTY 29 DEC 25050 CALL,65.0,2026-12-29,25050.0,CE',
].join('\n');

const BT_DAY = '2026-06-10';
/** One minute in each 15-minute candle is enough to build the candle. */
const BT_PATTERN = [
  ['09:15', 25010, 25020, 25000, 25015], ['09:30', 25015, 25025, 25005, 25010], ['09:45', 25010, 25022, 25002, 25012],
  ['10:00', 25010, 25015, 24985, 24995], ['10:15', 24990, 25030, 24980, 25025],
] as const;
/** A day with an opening range of 25000 to 25020, a breakout at 09:30, a retest at 09:35, then entry and both targets. */
const ORR_DAY = '2026-07-08';
const ORR_PATTERN = [
  ['09:15', 25010, 25020, 25000, 25015], ['09:20', 25015, 25018, 25002, 25010], ['09:25', 25010, 25015, 25005, 25012],
  ['09:30', 25012, 25040, 25010, 25035], ['09:35', 25035, 25038, 25019, 25030],
] as const;
const ORR_LATER = [
  ['09:40', 25030, 25030, 25019, 25022], ['09:41', 25022, 25032, 25021, 25031], ['09:42', 25031, 25045, 25030, 25044],
] as const;
const dhan = { upstox: [] as string[], rolling: [] as Array<Record<string, unknown>>, flaky: 0, noOptions: false, logins: [] as string[], loginClient: '1000', prices: {} as Record<string, Record<string, number>>, candles: [] as number[][], reject: false as boolean | '806' | '808', live: [] as number[][], upstoxPrices: {} as Record<string, number>, past: [] as number[][], holidays: [] as string[] };
const realFetch = global.fetch;

/** Dhan's order book for live trading. LIMIT orders fill at once at the last price unless `autoFill` is off. */
type BookOrder = Record<string, unknown> & { orderId: string; correlationId: string; orderStatus: string; quantity: number; securityId: string; exchangeSegment: string; transactionType: string; orderType: string };
const book = {
  orders: [] as BookOrder[], autoFill: true, refuse: '', refuseCode: 'DH-906', refuseStatus: 400, range: null as [number, number] | null, outOfRange: [] as number[], dropReply: false, positions: {} as Record<string, number>,
  reset() { this.orders = []; this.autoFill = true; this.refuse = ''; this.refuseCode = 'DH-906'; this.refuseStatus = 400; this.range = null; this.outOfRange = []; this.dropReply = false; this.positions = {}; },
  fill(order: BookOrder, price: number) {
    Object.assign(order, { orderStatus: 'TRADED', filledQty: order.quantity, averageTradedPrice: price });
    this.positions[order.securityId] = (this.positions[order.securityId] ?? 0) + (order.transactionType === 'BUY' ? 1 : -1) * order.quantity;
  },
  of(type: string) { return this.orders.filter((order: BookOrder) => order.orderType === type); },
};

function fakeOrders(url: string, init?: RequestInit): Response | null {
  const path = url.replace('https://api.dhan.co/v2', '');
  const method = init?.method ?? 'GET';
  if (path === '/positions') {
    return Response.json(Object.entries(book.positions).map(([securityId, netQty]) => ({ securityId, productType: 'INTRADAY', netQty })));
  }
  if (path === '/orders' && method === 'POST') {
    if (book.refuse) return Response.json({ errorType: 'Order_Error', errorCode: book.refuseCode, errorMessage: book.refuse }, { status: book.refuseStatus });
    const { price: limit } = JSON.parse(String(init!.body)) as { price: number };
    if (book.range && (limit < book.range[0] || limit > book.range[1])) {
      book.outOfRange.push(limit);
      return Response.json({ errorCode: 'DH-906', errorMessage: `Limit Price Out Of Range, Price Should Be In Range ${book.range[0].toFixed(2)} - ${book.range[1].toFixed(2)}.` }, { status: 400 });
    }
    const order = { ...JSON.parse(String(init!.body)), orderId: String(5000 + book.orders.length), orderStatus: 'PENDING', filledQty: 0, averageTradedPrice: 0 } as BookOrder;
    book.orders.push(order);
    if (book.autoFill && order.orderType === 'LIMIT') book.fill(order, dhan.prices[order.exchangeSegment][order.securityId]);
    if (book.dropReply) {
      book.dropReply = false;
      return new Response('gateway timeout', { status: 504 });
    }
    return Response.json({ orderId: order.orderId, orderStatus: order.orderStatus });
  }
  const byTag = path.match(/^\/orders\/external\/(.+)$/);
  const byId = path.match(/^\/orders\/(\d+)$/);
  const order = byTag ? book.orders.find((one) => one.correlationId === byTag[1]) : byId ? book.orders.find((one) => one.orderId === byId[1]) : undefined;
  if (!byTag && !byId) return null;
  if (!order) return Response.json({ errorCode: 'DH-905', errorMessage: 'No order' }, { status: 404 });
  if (method === 'DELETE') {
    if (order.orderStatus === 'PENDING') order.orderStatus = 'CANCELLED';
    return Response.json({ orderId: order.orderId, orderStatus: order.orderStatus }, { status: 202 });
  }
  return Response.json(order);
}

function fakeDhan(url: string, init?: RequestInit): Response {
  if (url.startsWith('https://api.upstox.com/v3/market-quote/ltp')) {
    dhan.upstox.push(decodeURIComponent(url));
    const keys = new URL(url).searchParams.get('instrument_key')!.split(',');
    const data = Object.fromEntries(keys.filter((key) => dhan.upstoxPrices[key]).map((key) => (
      [key.replace('|', ':'), { instrument_token: key, last_price: dhan.upstoxPrices[key] }])));
    return Response.json({ status: 'success', data });
  }
  if (url.startsWith('https://api.upstox.com/v2/market/holidays/')) {
    const closed = dhan.holidays.includes(url.split('/').pop()!);
    return Response.json({ status: 'success', data: closed ? [{ closed_exchanges: ['NSE', 'BSE'] }] : [] });
  }
  if (url.startsWith('https://api.upstox.com/v3/historical-candle/intraday/')) {
    const candles = dhan.live.map(([time, ...prices]) => [new Date(time * 1000).toISOString(), ...prices, 0, 0]).reverse();
    return Response.json({ status: 'success', data: { candles } });
  }
  if (url.startsWith('https://api.upstox.com/v3/historical-candle/')) {
    dhan.upstox.push(decodeURIComponent(url));
    if ((init!.headers as Record<string, string>).Authorization !== 'Bearer upstox-token') {
      return Response.json({ status: 'error', errors: [{ message: 'Invalid token' }] }, { status: 401 });
    }
    const [to, from] = url.split('/').slice(-2);
    if (from >= '2026-12-01') {
      return Response.json({ status: 'success', data: { candles: dhan.past.map(([time, ...prices]) => [new Date(time * 1000).toISOString(), ...prices, 0, 0]) } });
    }
    if (decodeURIComponent(url).includes('India VIX')) {
      const candles = BT_DAY >= from && BT_DAY <= to ? [[`${BT_DAY}T09:15:00+05:30`, 14, 14, 14, 14, 0, 0]] : [];
      return Response.json({ status: 'success', data: { candles } });
    }
    // Upstox sends the newest candle first.
    const rows = BT_DAY >= from && BT_DAY <= to
      ? [...BT_PATTERN, ['10:30', 25022, 25028, 25020, 25025], ['10:31', 25025, 25035, 25025, 25034], ['10:40', 25034, 25150, 25034, 25140]] : [];
    const candles = rows.map(([time, ...prices]) => [`${BT_DAY}T${time}:00+05:30`, ...prices, 0, 0]).reverse();
    return Response.json({ status: 'success', data: { candles } });
  }
  if (url.includes('scrip-master')) return new Response(CSV);
  if (url.startsWith('https://auth.dhan.co')) {
    const keys = init!.headers as Record<string, string>;
    dhan.logins.push(url);
    if (url.includes('/partner/') ? keys.partner_secret !== 'ps' : keys.app_secret !== 'as') return Response.json({}, { status: 401 });
    if (url.endsWith('/partner/generate-consent')) return Response.json({ consentId: 'c-1', consentStatus: 'GENERATED' });
    if (url.includes('/app/generate-consent')) return Response.json({ consentAppId: 'a-1', status: 'success' });
    return Response.json({ dhanClientId: dhan.loginClient, accessToken: 'otp-token' });
  }
  if (dhan.reject === '808') return Response.json({ data: { 808: 'Authentication Failed' }, status: 'failed' }, { status: 401 });
  if (url.endsWith('/profile') && dhan.reject !== true) return Response.json({ dhanClientId: '1000', dataPlan: 'Deactive' });
  if (dhan.reject === '806') return Response.json({ data: { 806: 'Data APIs not subscribed' }, status: 'failed' }, { status: 401 });
  if (dhan.reject) return Response.json({ errorCode: 'DH-901', errorMessage: 'Invalid token' }, { status: 401 });
  const orders = fakeOrders(url, init);
  if (orders) return orders;
  const body = JSON.parse(String(init?.body ?? '{}'));
  if (url.endsWith('/marketfeed/ltp')) {
    const data: Record<string, Record<string, { last_price: number }>> = {};
    for (const [segment, ids] of Object.entries(body as Record<string, number[]>)) {
      for (const id of ids) {
        const price = dhan.prices[segment]?.[id];
        if (price !== undefined) (data[segment] ??= {})[id] = { last_price: price };
      }
    }
    return Response.json({ data, status: 'success' });
  }
  if (url.endsWith('/charts/rollingoption')) {
    dhan.rolling.push(body);
    if (dhan.noOptions || ![BT_DAY, ORR_DAY].includes(body.fromDate)) return Response.json({ errorCode: 'DH-907', errorMessage: 'No data' }, { status: 400 });
    // The index rises through two strikes, so the rolling series change strike at 10:40.
    const offset = Number(String(body.strike).replace('ATM', '') || 0);
    const rows = body.fromDate === ORR_DAY
      ? [['09:40', 25000, 100, 104], ['09:41', 25050, 106, 110], ['09:42', 25050, 112, 120]] as const
      : [['10:31', 25050, 100, 104], ['10:40', 25150, 160, 170]] as const;
    const ce = {
      timestamp: rows.map(([time]) => ist(`${time}:00`, body.fromDate)),
      strike: rows.map(([, atm]) => atm + offset * 50),
      open: rows.map(([, , low]) => low), low: rows.map(([, , low]) => low),
      high: rows.map(([, , , high]) => high), close: rows.map(([, , , high]) => high),
    };
    return Response.json({ data: { ce, pe: null } });
  }
  if (url.endsWith('/charts/intraday') && body.toDate < '2026-12-01') {
    if (dhan.flaky > 0) {
      dhan.flaky -= 1;
      return Response.json({ errorCode: 'DH-904', errorMessage: 'Too many requests' }, { status: 429 });
    }
    if (ORR_DAY >= body.fromDate && ORR_DAY <= body.toDate) {
      const rows = [...ORR_PATTERN, ...ORR_LATER];
      const pick = (i: 1 | 2 | 3 | 4) => rows.map((row) => row[i]);
      return Response.json({ timestamp: rows.map(([time]) => ist(`${time}:00`, ORR_DAY)), open: pick(1), high: pick(2), low: pick(3), close: pick(4) });
    }
    if (BT_DAY < body.fromDate || BT_DAY > body.toDate) return Response.json({ errorCode: 'DH-907', errorMessage: 'No data' }, { status: 400 });
    const rows = [
      ...BT_PATTERN,
      ['10:30', 25022, 25028, 25020, 25025], // below the entry
      ['10:31', 25025, 25035, 25025, 25034], // entry 25030 in the middle of the minute
      ['10:40', 25034, 25150, 25034, 25140], // target
    ] as const;
    const times = rows.map(([time]) => ist(`${time}:00`, BT_DAY));
    const pick = (i: 1 | 2 | 3 | 4) => rows.map((row) => row[i]);
    return Response.json({ timestamp: times, open: pick(1), high: pick(2), low: pick(3), close: pick(4) });
  }
  if (url.endsWith('/charts/intraday')) {
    const column = (i: number) => dhan.candles.map((row) => row[i]);
    return Response.json({ timestamp: column(0), open: column(1), high: column(2), low: column(3), close: column(4) });
  }
  return new Response('not found', { status: 404 });
}

describe('India paper trading', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let engine: EngineService;
  let base: string;
  let trades: Model<Trade>;
  let deployments: Model<Deployment>;
  let accounts: Model<BrokerAccount>;
  const OWNER = String(new Types.ObjectId());
  const CUSTOMER = String(new Types.ObjectId());
  const OTHER = String(new Types.ObjectId());

  const call = async (method: string, path: string, body?: unknown, user = OWNER, role = 'super_admin') => {
    const token = app.get(JwtService).sign({ sub: user, role });
    const response = await realFetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const run = async (now: number, ownerId = OWNER) => engine.runAccount((await accounts.findOne({ ownerId }).exec())!, now);
  const only = async () => (await trades.findOne().lean().exec())!;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      MONGODB_URI: mongo.getUri('forex_test'),
      INDIA_DB_NAME: 'india_test',
      JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
      INDIA_ENCRYPTION_KEY: 'ab'.repeat(32),
      INDIA_ACCESS: 'admin',
      PLAN_FEATURE_ACCESS: 'false',
      UPSTOX_ANALYTICS_TOKEN: '',
      FIREBASE_SERVICE_ACCOUNT_JSON: '',
      FIREBASE_SERVICE_ACCOUNT_PATH: '',
      DHAN_API_KEY: '',
      DHAN_API_SECRET: '',
      DHAN_PARTNER_ID: '',
      DHAN_PARTNER_SECRET: '',
    });
    global.fetch = (async (url: string, init?: RequestInit) => fakeDhan(String(url), init)) as typeof fetch;
    app = await NestFactory.create(testApiModule(), { logger: false, abortOnError: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    app.get(TradeAlertService).onApplicationShutdown(); // the tests call check() with their own clock
    await app.get<Connection>(getConnectionToken()).collection('users').insertMany([
      { _id: new Types.ObjectId(OWNER), email: 'owner@example.com', role: 'super_admin' },
      { _id: new Types.ObjectId(CUSTOMER), email: 'customer@example.com', role: 'user' },
    ]);
    // Reads .env when imported, so import it only now: the values set above win over the file.
    const { IndiaWorkerModule } = await import('./india-worker.module');
    expect(process.env.MONGODB_URI).toBe(mongo.getUri('forex_test'));
    worker = await NestFactory.createApplicationContext(IndiaWorkerModule, { logger: false, abortOnError: false });
    expect(worker.get<Connection>(getConnectionToken()).port).toBe(mongo.instanceInfo!.port);
    engine = worker.get(EngineService);
    trades = app.get(getModelToken(Trade.name, INDIA_CONNECTION));
    deployments = app.get(getModelToken(Deployment.name, INDIA_CONNECTION));
    accounts = app.get(getModelToken(BrokerAccount.name, INDIA_CONNECTION));
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await worker?.close();
    await app?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all([trades.deleteMany({}), deployments.deleteMany({}), accounts.deleteMany({})]);
    (engine as unknown as { candleRetryAt: Map<string, number> }).candleRetryAt.clear();
    dhan.reject = false;
    dhan.prices = { IDX_I: { 13: 25000 }, NSE_FNO: { 101: 120, 102: 100, 103: 90, 104: 180 } };
    // 15-minute candles; 10:15 engulfs 10:00. Buy above 25030, pattern low 24980.
    dhan.candles = [
      [ist('09:15:00'), 25010, 25020, 25000, 25015],
      [ist('09:30:00'), 25015, 25025, 25005, 25010],
      [ist('09:45:00'), 25010, 25022, 25002, 25012],
      [ist('10:00:00'), 25010, 25015, 24985, 24995],
      [ist('10:15:00'), 24990, 25030, 24980, 25025],
      [ist('10:30:00'), 25025, 25026, 25020, 25022], // still forming at 10:30
    ];
    const connected = await call('POST', '/india/account', { brokerId: 'dhan', clientId: '1000', accessToken: 'secret-token' });
    expect(connected.status).toBe(201);
    const created = await call('POST', '/india/deployments', {
      strategyId: 'BULLISH_ENGULFING', underlying: 'NIFTY', timeframe: 15, lots: 2, slBufferPoints: 5,
    });
    expect(created.status).toBe(201);
    await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
  });

  it('reports the worker, then leaves the engine lease free when the worker stops', async () => {
    const runner = worker.get(IndiaWorkerService);
    const running = async () => (await call('GET', '/india/overview')).body.engineRunning;
    for (let i = 0; i < 50 && !(await running()); i += 1) await new Promise((done) => setTimeout(done, 100));
    expect(await running()).toBe(true);
    await runner.onApplicationShutdown(); // the other tests move the clock themselves
    expect(await running()).toBe(false);
  });

  it('lets every strategy go live, once the user confirms it', async () => {
    app.get(ConfigService).set('INDIA_LIVE', 'owner');
    try {
      const { options } = (await call('GET', '/india/overview')).body;
      for (const { id, timeframes } of options.strategies as Array<{ id: string; timeframes?: number[] }>) {
        await deployments.deleteMany({});
        const created = await call('POST', '/india/deployments', {
          strategyId: id, underlying: 'NIFTY', timeframe: timeframes?.[0] ?? 5, lots: 2, slBufferPoints: 0,
        });
        expect([id, created.status]).toEqual([id, 201]);
        const path = `/india/deployments/${created.body._id}`;
        expect([id, (await call('PATCH', path, { mode: 'LIVE' })).body.message]).toEqual([id, expect.stringMatching(/Confirm/)]);
        expect([id, (await call('PATCH', path, { mode: 'LIVE', confirmLive: true })).body.mode]).toEqual([id, 'LIVE']);
      }
      expect(options.strategies).toHaveLength(tradingStrategies().length);
    } finally {
      app.get(ConfigService).set('INDIA_LIVE', 'off');
    }
  });

  it('FVG + IFVG: each entry can be switched off and is handed to the strategy; the last one stays on', async () => {
    const seen = jest.spyOn(findStrategy('FVG_IFVG')!, 'evaluate').mockReturnValue(null);
    try {
      const { options } = (await call('GET', '/india/overview')).body;
      expect(options.strategies.find((s: { id: string }) => s.id === 'FVG_IFVG')).toMatchObject({ fvgEntries: true });
      const created = await call('POST', '/india/deployments', { strategyId: 'FVG_IFVG', underlying: 'NIFTY', timeframe: 15, lots: 1, slBufferPoints: 2 });
      expect(created.status).toBe(201);
      const path = `/india/deployments/${created.body._id}`;
      expect((await call('PATCH', path, { enableBreakaway: false, enableIfvg: false })).body).toMatchObject({ enableBreakaway: false, enableIfvg: false });
      expect((await call('PATCH', path, { enablePullback: false })).body.message).toMatch(/at least one/);
      await deployments.updateOne({ _id: created.body._id }, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
      await run(ist('10:30:05'));
      expect(seen.mock.calls[0][1]).toMatchObject({ slBufferPoints: 2, enableBreakaway: false, enableIfvg: false });
    } finally {
      seen.mockRestore();
    }
  });

  it('a target is saved, changed and put back to the strategy default; India Fusion AI has none', async () => {
    const strategy = findStrategy('FVG_IFVG')!;
    const time = ist('10:15:00');
    const seen = jest.spyOn(strategy, 'evaluate').mockImplementation(() => (
      { side: 'BUY', entryType: 'LIMIT', entry: 25000, stopLoss: 24980, target: 25040, barTime: time }));
    try {
      const { options } = (await call('GET', '/india/overview')).body;
      expect(options.strategies.filter((s: { fixedTarget?: boolean }) => s.fixedTarget).map((s: { id: string }) => s.id)).toEqual(['FUSION_AI']);
      const body = { strategyId: 'FVG_IFVG', underlying: 'NIFTY', timeframe: 15, lots: 1, slBufferPoints: 2 };
      expect((await call('POST', '/india/deployments', { ...body, targetR: 6 })).status).toBe(400);
      await deployments.deleteMany({});
      const created = await call('POST', '/india/deployments', { ...body, targetR: 3 });
      expect(created.body).toMatchObject({ targetR: 3 });
      const path = `/india/deployments/${created.body._id}`;
      const next = async () => {
        await trades.deleteMany({});
        await deployments.updateOne({ _id: created.body._id }, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
        await run(ist('10:30:05'));
        return (await trades.findOne().lean())?.spotTarget;
      };
      expect(await next()).toBe(25060);
      // The setup that is waiting keeps its target.
      expect((await call('PATCH', path, { targetR: 5 })).body).toMatchObject({ targetR: 5 });
      expect(await trades.findOne().lean()).toMatchObject({ spotTarget: 25060 });
      expect(await next()).toBe(25100);
      expect((await call('PATCH', path, { targetR: 0 })).status).toBe(200);
      expect(await next()).toBe(25040);
      expect((await call('PATCH', path, { stopPoints: 0.5 })).status).toBe(400);
      expect((await call('PATCH', path, { stopPoints: 50 })).body).toMatchObject({ stopPoints: 50 });
      expect(await next()).toBe(25100);
      expect(await trades.findOne().lean()).toMatchObject({ spotStop: 24950, spotCancel: 24980 });
      expect((await call('PATCH', path, { stopPoints: 0 })).status).toBe(200);
      expect(await next()).toBe(25040);
    } finally {
      seen.mockRestore();
    }
  });

  describe('Ichimoku Cloud', () => {
    const body = { strategyId: 'ICHIMOKU_CLOUD', underlying: 'NIFTY', timeframe: 15, lots: 3, slBufferPoints: 0 };
    afterEach(() => jest.restoreAllMocks());

    it('is offered with its settings, takes any lots and can go live within the lot limit', async () => {
      const { options } = (await call('GET', '/india/overview')).body;
      expect(options.strategies.find((s: { id: string }) => s.id === 'ICHIMOKU_CLOUD')).toMatchObject({ sellsByLots: false, configurable: true, tradeOnly: false });
      expect((await call('POST', '/india/deployments', { ...body, timeframe: 5, lots: 1 })).status).toBe(201);
      const created = await call('POST', '/india/deployments', body);
      expect(created.status).toBe(201);
      const path = `/india/deployments/${created.body._id}`;
      const servers = (value: string) => [app, worker].forEach((one) => one.get(ConfigService).set('INDIA_LIVE', value));
      servers('owner');
      try {
        expect((await call('PATCH', path, { mode: 'LIVE' })).body.message).toMatch(/Confirm/);
        expect((await call('PATCH', path, { mode: 'LIVE', confirmLive: true })).body.message).toMatch(/live limit of 2 lots/);
        expect((await call('PATCH', '/india/account/live', { maxLots: 3 })).status).toBe(200);
        expect((await call('PATCH', path, { mode: 'LIVE', confirmLive: true })).body).toMatchObject({ mode: 'LIVE' });
        // The other settings, and stopping, work also after live access has ended; starting does not.
        servers('off');
        expect((await call('PATCH', path, { tradeSide: 'BUY' })).body).toMatchObject({ mode: 'LIVE', tradeSide: 'BUY' });
        expect((await call('PATCH', path, { enabled: false })).status).toBe(200);
        expect((await call('PATCH', path, { enabled: true })).body.message).toMatch(/not open/);
      } finally {
        servers('off');
      }
    });

    it('saves its settings, hands them to the strategy from the next candle, and refuses them elsewhere', async () => {
      const seen = jest.spyOn(findStrategy('ICHIMOKU_CLOUD')!, 'evaluate').mockReturnValue(null);
      const plain = (await deployments.findOne().lean())!;
      expect((await call('PATCH', `/india/deployments/${String(plain._id)}`, { tradeSide: 'BUY' })).body.message).toMatch(/has no side, max SL/);
      await deployments.deleteMany({});
      const created = await call('POST', '/india/deployments', { ...body, strictLagging: false });
      // Older apps still send the two rules that are gone: taken without an error, not saved.
      expect(created.status).toBe(201);
      expect(created.body.strictLagging).toBeUndefined();
      const path = `/india/deployments/${created.body._id}`;
      expect((await call('PATCH', path, { maxTradesPerDay: -1 })).status).toBe(400);
      expect((await call('PATCH', path, { tradeSide: 'UP' })).status).toBe(400);
      expect((await call('PATCH', path, { maxStopPercent: -0.1 })).status).toBe(400);
      expect((await call('PATCH', path, { maxStopPercent: 5.1 })).status).toBe(400);
      // 0 turns the limit off and is saved like any other value.
      expect((await call('PATCH', path, { maxStopPercent: 0 })).body).toMatchObject({ maxStopPercent: 0 });
      const saved = { tradeSide: 'SELL', maxStopPercent: 0.3, maxTradesPerDay: 2, lots: 6, slBufferPoints: 4 };
      expect((await call('PATCH', path, saved)).body).toMatchObject(saved);
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
      await run(ist('10:30:05'));
      expect(seen.mock.calls[0][1]).toMatchObject({ slBufferPoints: 4, tradeSide: 'SELL', maxStopPercent: 0.3 });
    });

    it('takes no more trades than the daily limit', async () => {
      const seen = jest.spyOn(findStrategy('ICHIMOKU_CLOUD')!, 'evaluate').mockReturnValue(null);
      await deployments.deleteMany({});
      const { _id } = (await call('POST', '/india/deployments', { ...body, maxTradesPerDay: 1 })).body;
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
      await trades.create({
        ownerId: OWNER, deploymentId: _id, brokerId: 'dhan', strategyId: 'ICHIMOKU_CLOUD', underlying: 'NIFTY', timeframe: 15, side: 'BUY',
        tradingDay: '2026-12-16', barTime: ist('09:15:00'), status: 'CLOSED', entryType: 'MARKET', spotEntry: 25000, spotStop: 24900, lots: 3,
        exitAt: new Date(ist('09:50:00') * 1000),
      });
      await run(ist('10:30:05'));
      expect(seen).not.toHaveBeenCalled();
      await deployments.updateOne({}, { $set: { maxTradesPerDay: 2, lastBarTime: ist('10:00:00') } });
      await run(ist('10:30:06'));
      expect(seen).toHaveBeenCalledTimes(1);
    });

    it('paper: any lots are sold in whole lots, and the positions say how many', async () => {
      const strategy = findStrategy('ICHIMOKU_CLOUD')!;
      jest.spyOn(strategy as Required<typeof strategy>, 'partExits').mockImplementation(() => [{ part: 'CONVERSION' }]);
      dhan.candles = [...dhan.candles.filter((row) => row[0] < ist('10:30:00')), [ist('10:30:00'), 25025, 25030, 25020, 25025]];
      dhan.prices.IDX_I[13] = 25025;
      const option = { optionSegment: 'NSE_FNO', optionId: '102', optionSymbol: 'X', optionType: 'CE', strike: 25050, expiry: '2026-12-22' };
      dhan.prices.NSE_FNO[102] = 130;
      const hold = async (lots: number) => {
        await trades.deleteMany({});
        await trades.create({
          ...option, ownerId: OWNER, deploymentId: 'd', brokerId: 'dhan', strategyId: 'ICHIMOKU_CLOUD', underlying: 'NIFTY', timeframe: 15, side: 'BUY',
          tradingDay: '2026-12-16', barTime: ist('10:15:00'), status: 'OPEN', entryType: 'MARKET', spotEntry: 25025, spotStop: 24900,
          lots, quantity: lots * 65, entryPrice: 100, entryAt: new Date(ist('10:30:05') * 1000),
        });
      };
      await hold(5);
      await run(ist('10:45:05'));
      await run(ist('10:45:06'));
      expect(await only()).toMatchObject({ status: 'OPEN', target1Quantity: 65, partSales: [{ part: 'CONVERSION', quantity: 65, price: 130 }] });
      expect(JSON.stringify((await call('GET', '/india/positions')).body)).toContain('"lotsSold":1');
      await hold(1);
      await run(ist('10:45:15'));
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'CONVERSION', pnl: 65 * 30 });
    });

    it('buys at once, sells a third at each line and the rest at the cloud', async () => {
      const strategy = findStrategy('ICHIMOKU_CLOUD')!;
      jest.spyOn(strategy, 'evaluate').mockImplementation((bars) => (bars[bars.length - 1].time === ist('10:15:00')
        ? { side: 'BUY', entryType: 'MARKET', entry: 25025, stopLoss: 24900, barTime: ist('10:15:00') } : null));
      const parts: Record<number, Array<{ part: string; all?: boolean }>> = {
        [ist('10:30:00')]: [{ part: 'CONVERSION' }], [ist('10:45:00')]: [{ part: 'CONVERSION' }, { part: 'BASE' }],
        [ist('11:00:00')]: [{ part: 'CLOUD', all: true }],
      };
      jest.spyOn(strategy as Required<typeof strategy>, 'partExits').mockImplementation((bars, i) => parts[bars[i].time] ?? []);
      await deployments.deleteMany({});
      await call('POST', '/india/deployments', body);
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });

      dhan.prices.IDX_I[13] = 25025;
      await run(ist('10:30:05'));
      await run(ist('10:30:06'));
      const bought = await only();
      expect(bought).toMatchObject({ status: 'OPEN', quantity: 195 });
      expect(bought.spotTarget).toBeUndefined();
      const id = Number(bought.optionId);
      const entry = bought.entryPrice!;

      const next = async (start: string, now: string, price: number) => {
        dhan.candles = [...dhan.candles.filter((row) => row[0] < ist(start)), [ist(start), 25025, 25030, 25020, 25025]];
        dhan.prices.NSE_FNO[id] = price;
        await run(ist(now));
        await run(ist(now) + 1); // nothing is sold twice
      };
      await next('10:30:00', '10:45:05', entry + 30);
      expect(await only()).toMatchObject({ status: 'OPEN', target1Done: false, target1Quantity: 65, target1Price: entry + 30, partSales: [{ part: 'CONVERSION' }] });
      await next('10:45:00', '11:00:05', entry + 10);
      expect(await only()).toMatchObject({ status: 'OPEN', target1Quantity: 130, target1Price: entry + 20 });
      const position = (await call('GET', '/india/positions')).body;
      expect(JSON.stringify(position)).toContain('"partsSold":2');
      await next('11:00:00', '11:15:05', entry - 5);
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'CLOUD', pnl: 65 * (30 + 10 - 5) });
    });

    it('turns round on one candle, also when the old trade could not be sold on the first pass', async () => {
      const strategy = findStrategy('ICHIMOKU_CLOUD')!;
      jest.spyOn(strategy, 'evaluate').mockImplementation((bars) => {
        const { time } = bars[bars.length - 1];
        return time === ist('10:15:00') ? { side: 'BUY', entryType: 'MARKET', entry: 25025, stopLoss: 24900, barTime: time }
          : time === ist('10:30:00') ? { side: 'SELL', entryType: 'MARKET', entry: 25025, stopLoss: 25100, barTime: time } : null;
      });
      jest.spyOn(strategy as Required<typeof strategy>, 'partExits').mockImplementation((bars, i, side) => (
        side === 'BUY' && bars[i].time === ist('10:30:00') ? [{ part: 'CLOUD', all: true }] : []));
      await deployments.deleteMany({});
      await call('POST', '/india/deployments', { ...body, lots: 1 });
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
      dhan.prices.IDX_I[13] = 25025;
      await run(ist('10:30:05'));
      await run(ist('10:30:06'));
      const bought = await only();
      expect(bought).toMatchObject({ status: 'OPEN', side: 'BUY' });
      dhan.candles = [...dhan.candles.filter((row) => row[0] < ist('10:30:00')), [ist('10:30:00'), 25025, 25030, 25020, 25025]];
      const price = dhan.prices.NSE_FNO[Number(bought.optionId)];
      // No option price on this pass: the trade cannot be sold yet.
      delete dhan.prices.NSE_FNO[Number(bought.optionId)];
      await run(ist('10:45:05'));
      expect(await only()).toMatchObject({ status: 'OPEN', side: 'BUY', partExit: 'CLOUD' });
      dhan.prices.NSE_FNO[Number(bought.optionId)] = price;
      await run(ist('10:45:08'));
      await run(ist('10:45:09'));
      const both = await trades.find().sort({ barTime: 1 }).lean();
      expect(both.map((trade) => [trade.side, trade.exitReason ?? trade.status])).toEqual([['BUY', 'CLOUD'], ['SELL', 'OPEN']]);
    });

    it('with a chosen target it sells there, before the opposite cross', async () => {
      const strategy = findStrategy('ICHIMOKU_CLOUD')!;
      jest.spyOn(strategy, 'evaluate').mockReturnValue({ side: 'BUY', entryType: 'MARKET', entry: 25025, stopLoss: 25005, barTime: ist('10:15:00') });
      await deployments.deleteMany({});
      expect((await call('POST', '/india/deployments', { ...body, targetR: 2 })).status).toBe(201);
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
      dhan.prices.IDX_I[13] = 25025;
      await run(ist('10:30:05'));
      await run(ist('10:30:06'));
      expect(await only()).toMatchObject({ status: 'OPEN', spotTarget: 25065 });
      dhan.prices.IDX_I[13] = 25064;
      await run(ist('10:33:05'));
      expect(await only()).toMatchObject({ status: 'OPEN' });
      dhan.prices.IDX_I[13] = 25066;
      await run(ist('10:33:08'));
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET' });
    });

    it('without candles the stop still ends the trade', async () => {
      const strategy = findStrategy('ICHIMOKU_CLOUD')!;
      jest.spyOn(strategy, 'evaluate').mockReturnValue({ side: 'BUY', entryType: 'MARKET', entry: 25025, stopLoss: 24900, barTime: ist('10:15:00') });
      await deployments.deleteMany({});
      await call('POST', '/india/deployments', body);
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
      dhan.prices.IDX_I[13] = 25025;
      await run(ist('10:30:05'));
      await run(ist('10:30:06'));
      dhan.candles = [];
      dhan.prices.IDX_I[13] = 24890;
      await run(ist('10:45:05'));
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'STOP_LOSS' });
    });
  });

  it('keeps India data out of the forex database and has no engine in the API', async () => {
    const names = (await app.get<Connection>(getConnectionToken()).listCollections()).map((c) => c.name);
    expect(names).not.toEqual(expect.arrayContaining(['trades']));
    expect(names).not.toEqual(expect.arrayContaining(['deployments']));
    expect(accounts.db.name).toBe('india_test');
    expect(() => app.get(EngineService, { strict: false })).toThrow();
  });

  describe('live trading', () => {
    const liveServer = (value: string) => [app, worker].forEach((one) => one.get(ConfigService).set('INDIA_LIVE', value));
    const goLive = async () => {
      const id = String((await deployments.findOne().lean())!._id);
      return call('PATCH', `/india/deployments/${id}`, { mode: 'LIVE', confirmLive: true });
    };
    /** Engine passes one second apart, from `start` (IST time) on. */
    const passes = async (start: string, count: number) => {
      for (let i = 0; i < count; i += 1) await run(ist(start) + i);
    };
    /** Live setup found, then bought: entry 25030 is reached, the ATM call (102) costs 100. */
    const holdLive = async () => {
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      expect(await only()).toMatchObject({ status: 'WAITING', mode: 'LIVE' });
      dhan.prices.IDX_I[13] = 25031;
      await passes('10:32:00', 3);
      expect(await only()).toMatchObject({ status: 'OPEN', liveStep: 'HOLDING', entryPrice: 100, quantity: 130 });
    };

    beforeEach(() => {
      book.reset();
      liveServer('owner');
    });
    afterAll(() => liveServer('off'));

    it('switches a strategy to live only when the server allows it, with a confirmation, within the lot limit', async () => {
      liveServer('off');
      expect((await goLive()).body.message).toMatch(/not open/);
      expect((await call('GET', '/india/overview')).body.live).toMatchObject({ server: 'off', allowed: false });
      liveServer('owner');
      const id = String((await deployments.findOne().lean())!._id);
      expect((await call('PATCH', `/india/deployments/${id}`, { mode: 'LIVE' })).body.message).toMatch(/Confirm/);
      expect((await goLive()).status).toBe(200);
      expect((await call('PATCH', `/india/deployments/${id}`, { lots: 4 })).body.message).toMatch(/live limit of 2 lots/);
      expect((await call('PATCH', '/india/account/live', { maxLots: 4, maxDailyLoss: 8000 })).status).toBe(200);
      expect((await call('PATCH', `/india/deployments/${id}`, { lots: 4 })).status).toBe(200);
      expect((await call('GET', '/india/overview')).body.live).toMatchObject({ server: 'owner', allowed: true, maxLots: 4, maxDailyLoss: 8000 });
      // In owner mode a customer cannot trade live.
      expect((await call('GET', '/india/overview', undefined, CUSTOMER, 'admin')).body.live.allowed).toBe(false);
    });

    it('buys with a limit order, keeps a stop at the broker, and sells at the target with the real fills', async () => {
      await holdLive();
      const [entry] = book.of('LIMIT');
      expect(entry).toMatchObject({ transactionType: 'BUY', exchangeSegment: 'NSE_FNO', securityId: '102', productType: 'INTRADAY', quantity: 130, price: 102 });
      expect(String(entry.correlationId).length).toBeLessThanOrEqual(30);
      // Safety stop: the option falling by the index risk (55): trigger 45, limit 36.
      expect(book.of('STOP_LOSS')).toEqual([expect.objectContaining({ transactionType: 'SELL', quantity: 130, triggerPrice: 45, price: 36, orderStatus: 'PENDING' })]);

      dhan.prices.IDX_I[13] = 25141;
      dhan.prices.NSE_FNO[102] = 155.5;
      await passes('11:00:05', 5);
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET', exitPrice: 155.5, pnl: 7215, openQuantity: 0 });
      expect(book.of('STOP_LOSS')[0].orderStatus).toBe('CANCELLED'); // cancelled before selling
      expect(book.orders.map((order) => `${order.transactionType} ${order.orderType} ${order.orderStatus}`)).toEqual([
        'BUY LIMIT TRADED', 'SELL STOP_LOSS CANCELLED', 'SELL LIMIT TRADED',
      ]);
      expect(book.positions['102']).toBe(0);
    });

    describe('a strategy that sells in thirds', () => {
      afterEach(() => jest.restoreAllMocks());
      const parts: Record<number, Array<{ part: string; all?: boolean }>> = {};
      /** Bought live at 100 with `lots`; `step` closes the next candle, on which `parts` says what to sell, at `price`. */
      const holdThirds = async (lots = 3) => {
        for (const key of Object.keys(parts)) delete parts[Number(key)];
        const strategy = findStrategy('ICHIMOKU_CLOUD')!;
        jest.spyOn(strategy, 'evaluate').mockImplementation((bars) => (bars[bars.length - 1].time === ist('10:15:00')
          ? { side: 'BUY', entryType: 'MARKET', entry: 25025, stopLoss: 24970, barTime: ist('10:15:00') } : null));
        jest.spyOn(strategy as Required<typeof strategy>, 'partExits').mockImplementation((bars, i) => parts[bars[i].time] ?? []);
        await deployments.deleteMany({});
        await call('PATCH', '/india/account/live', { maxLots: 6 });
        const { _id } = (await call('POST', '/india/deployments', { strategyId: 'ICHIMOKU_CLOUD', underlying: 'NIFTY', timeframe: 15, lots, slBufferPoints: 0 })).body;
        expect((await call('PATCH', `/india/deployments/${_id}`, { mode: 'LIVE', confirmLive: true })).status).toBe(200);
        await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
        dhan.prices.IDX_I[13] = 25030; // the 25050 call (102)
        await passes('10:30:05', 5);
        expect(await only()).toMatchObject({ status: 'OPEN', liveStep: 'HOLDING', entryPrice: 100, quantity: lots * 65 });
      };
      const step = async (candle: string, now: string, price: number, count = 8) => {
        dhan.candles = [...dhan.candles.filter((row) => row[0] < ist(candle)), [ist(candle), 25025, 25030, 25020, 25025]];
        dhan.prices.NSE_FNO[102] = price;
        await passes(now, count);
      };
      const stops = () => book.of('STOP_LOSS').map((order: BookOrder) => `${order.quantity} ${order.orderStatus}`);
      const sells = () => book.of('LIMIT').filter((order: BookOrder) => order.transactionType === 'SELL').map((order: BookOrder) => order.quantity);

      it('sells a third at each line and the rest at the cloud, with the stop at the broker for what is left', async () => {
        await holdThirds();
        expect(stops()).toEqual(['195 PENDING']);
        parts[ist('10:30:00')] = [{ part: 'CONVERSION' }];
        await step('10:30:00', '10:45:05', 130);
        expect(await only()).toMatchObject({
          status: 'OPEN', liveStep: 'HOLDING', openQuantity: 130, target1Done: false, target1Quantity: 65, target1Price: 130,
          partSales: [{ part: 'CONVERSION', quantity: 65, price: 130 }],
        });
        expect(stops()).toEqual(['195 CANCELLED', '130 PENDING']);
        // The stop stays where the strategy put it: the index back at the entry does not end the trade.
        dhan.prices.IDX_I[13] = 25000;
        parts[ist('10:45:00')] = [{ part: 'CONVERSION' }, { part: 'BASE' }];
        await step('10:45:00', '11:00:05', 110);
        expect(await only()).toMatchObject({
          status: 'OPEN', openQuantity: 65, target1Quantity: 130, target1Price: 120, partSales: [{ part: 'CONVERSION', price: 130 }, { part: 'BASE', quantity: 65, price: 110 }],
        });
        parts[ist('11:00:00')] = [{ part: 'CLOUD', all: true }];
        await step('11:00:00', '11:15:05', 95);
        expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'CLOUD', exitPrice: 95, pnl: 65 * (30 + 10 - 5), openQuantity: 0 });
        expect(sells()).toEqual([65, 65, 65]);
        expect(stops()).toEqual(['195 CANCELLED', '130 CANCELLED', '65 CANCELLED']);
        expect(book.positions['102']).toBe(0);
      });

      it('sells two thirds together when one candle breaks both lines', async () => {
        await holdThirds(6);
        parts[ist('10:30:00')] = [{ part: 'CONVERSION' }, { part: 'BASE' }];
        await step('10:30:00', '10:45:05', 120);
        expect(sells()).toEqual([260]);
        expect(await only()).toMatchObject({
          openQuantity: 130, partSales: [{ part: 'CONVERSION', quantity: 130, price: 120 }, { part: 'BASE', quantity: 130, price: 120 }],
        });
      });

      it('keeps whole lots when only a part of the order was bought', async () => {
        await holdThirds();
        // Two of three lots: one at the first line, the other at the second.
        await trades.updateOne({}, { $set: { quantity: 130, openQuantity: 130, 'orders.0.filled': 130 } });
        book.positions['102'] = 130;
        parts[ist('10:30:00')] = [{ part: 'CONVERSION' }];
        await step('10:30:00', '10:45:05', 120);
        expect(sells()).toEqual([65]);
        expect((await only()).partSales).toMatchObject([{ part: 'CONVERSION', quantity: 65 }]);
        parts[ist('10:45:00')] = [{ part: 'CONVERSION' }, { part: 'BASE' }];
        await step('10:45:00', '11:00:05', 120);
        expect(sells()).toEqual([65, 65]);
        expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'BASE', openQuantity: 0 });
        expect(book.positions['102']).toBe(0);
      });

      it('one lot leaves at the first line', async () => {
        await holdThirds(1);
        parts[ist('10:30:00')] = [{ part: 'CONVERSION' }];
        await step('10:30:00', '10:45:05', 130);
        expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'CONVERSION', exitPrice: 130, pnl: 65 * 30, openQuantity: 0 });
        expect(book.positions['102']).toBe(0);
      });

      it('sells again at the conversion line only after a candle closed back over it', async () => {
        await holdThirds(2);
        parts[ist('10:30:00')] = [{ part: 'CONVERSION' }];
        parts[ist('10:45:00')] = [{ part: 'CONVERSION' }];
        parts[ist('11:15:00')] = [{ part: 'CONVERSION' }];
        await step('10:30:00', '10:45:05', 130);
        await step('10:45:00', '11:00:05', 125);
        await step('11:00:00', '11:15:05', 150);
        expect(sells()).toEqual([65]);
        await step('11:15:00', '11:30:05', 140);
        expect(sells()).toEqual([65, 65]);
        expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'CONVERSION', pnl: 65 * (30 + 40) });
      });

      it('sells everything left at the stop, also after a third was sold', async () => {
        await holdThirds();
        parts[ist('10:30:00')] = [{ part: 'CONVERSION' }];
        await step('10:30:00', '10:45:05', 130);
        dhan.prices.IDX_I[13] = 24969;
        dhan.prices.NSE_FNO[102] = 80;
        await passes('10:50:00', 6);
        expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'STOP_LOSS', exitPrice: 80, pnl: 65 * 30 - 130 * 20 });
        expect(book.positions['102']).toBe(0);
      });

      it('finds the sale of a third again when the broker\'s answer was lost, and never sells it twice', async () => {
        await holdThirds();
        parts[ist('10:30:00')] = [{ part: 'CONVERSION' }];
        await step('10:30:00', '10:45:05', 130, 2); // the broker stop is being cancelled
        book.dropReply = true;
        await passes('10:45:07', 8);
        expect(sells()).toEqual([65]);
        expect(await only()).toMatchObject({ status: 'OPEN', openQuantity: 130, target1Quantity: 65 });
        expect(book.positions['102']).toBe(130);
      });
    });

    it.each([[1, 0], [2, 65]])('SL trail with %i lots: sells whole lots at TP1, the rest at the entry', async (lots, sold) => {
      const id = String((await deployments.findOne().lean())!._id);
      expect((await call('PATCH', `/india/deployments/${id}`, { lots, slTrail: true })).status).toBe(200);
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await passes('10:32:00', 3);
      dhan.prices.IDX_I[13] = 25086;
      dhan.prices.NSE_FNO[102] = 130;
      await passes('10:40:00', 6);
      const step = await only();
      expect(step).toMatchObject({ status: 'OPEN', liveStep: 'HOLDING', target1Done: true, openQuantity: lots * 65 - sold });
      expect(step.target1Quantity ?? 0).toBe(sold);
      dhan.prices.IDX_I[13] = 25029;
      dhan.prices.NSE_FNO[102] = 99;
      await passes('10:50:00', 6);
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'BREAKEVEN', openQuantity: 0, pnl: sold * 30 - (lots * 65 - sold) });
      expect(book.positions['102']).toBe(0);
    });

    it('closes the trade when the broker stop sells, without selling again', async () => {
      await holdLive();
      book.fill(book.of('STOP_LOSS')[0], 44);
      await passes('10:33:00', 2); // the stop is checked every 30 seconds
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'BROKER_STOP', exitPrice: 44, pnl: -7280 });
      expect(book.orders).toHaveLength(2);
      expect(book.positions['102']).toBe(0);
    });

    it('never sells what the broker does not hold: a position closed in the broker app', async () => {
      await holdLive();
      book.positions['102'] = 0; // sold by hand in Dhan
      dhan.prices.IDX_I[13] = 25141;
      await passes('10:35:00', 4);
      const trade = await only();
      expect(trade).toMatchObject({ status: 'CLOSED', exitReason: 'NO_POSITION' });
      expect(trade.pnl).toBeUndefined();
      expect(book.orders.filter((order) => order.transactionType === 'SELL' && order.orderType === 'LIMIT')).toHaveLength(0);
      expect(book.positions['102']).toBe(0);
    });

    it('sends an unfilled entry again at the new price, three times at most, never two at once', async () => {
      const active = async () => (await call('GET', '/india/overview')).body.active[0];
      book.autoFill = false;
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      expect((await active()).orderText).toMatch(/not sent to Dhan yet/);
      dhan.prices.IDX_I[13] = 25031;
      await run(ist('10:32:00'));
      await run(ist('10:32:01'));
      expect((await active()).orderText).toBe('Buy at Dhan: pending, ₹102, no. 5000');
      await passes('10:32:16', 2); // cancelled at the broker, back to waiting
      expect(await only()).toMatchObject({ status: 'WAITING', liveError: expect.stringMatching(/Order 1 of 3 was not filled at ₹102/) });
      expect((await only()).liveStep).toBeUndefined();
      expect((await only()).optionId).toBeUndefined();
      expect(book.orders.map((order) => order.orderStatus)).toEqual(['CANCELLED']);

      dhan.prices.IDX_I[13] = 25020; // back below the entry: nothing is sent
      await run(ist('10:32:18'));
      expect(book.orders).toHaveLength(1);
      dhan.prices.IDX_I[13] = 25031;
      dhan.prices.NSE_FNO[102] = 110;
      await run(ist('10:32:19'));
      expect(book.orders[1]).toMatchObject({ orderStatus: 'PENDING', price: 112.2 });
      await passes('10:32:35', 3);
      expect(book.orders.map((order) => order.orderStatus)).toEqual(['CANCELLED', 'CANCELLED', 'PENDING']);
      book.fill(book.orders[2], 111);
      await run(ist('10:32:39'));
      expect(await only()).toMatchObject({ status: 'OPEN', liveStep: 'HOLDING', entryPrice: 111, quantity: 130, liveError: '' });
      expect(book.orders.filter((order) => order.transactionType === 'BUY')).toHaveLength(3);
    });

    it('ends the setup when it is no longer valid after an unfilled order, or the order was cancelled in the broker app', async () => {
      book.autoFill = false;
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await run(ist('10:32:00'));
      await passes('10:32:16', 2);
      dhan.prices.IDX_I[13] = 24900; // beyond the SL
      await run(ist('10:32:19'));
      expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'NOT_FILLED', liveError: expect.stringMatching(/1 order was sent/) });

      await trades.deleteMany({});
      await deployments.updateOne({}, { $set: { lastBarTime: ist('10:00:00') } });
      dhan.prices.IDX_I[13] = 25000;
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await run(ist('10:32:00'));
      book.orders[1].orderStatus = 'CANCELLED';
      await passes('10:32:02', 3);
      expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'NOT_FILLED' });
      expect(book.orders).toHaveLength(2);
    });

    it('sends the order again when it never reached the broker', async () => {
      Object.assign(book, { refuse: 'gateway timeout', refuseCode: '', refuseStatus: 504 });
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await run(ist('10:32:00'));
      await run(ist('10:32:10'));
      expect((await only()).liveStep).toBe('ENTERING'); // it may still be on its way
      book.refuse = '';
      await passes('10:32:31', 4);
      expect(await only()).toMatchObject({ status: 'OPEN', entryPrice: 100 });
      expect(book.of('LIMIT')).toHaveLength(1);
    });

    it('notifies when a live order was not placed or filled, but not when the user stopped it', async () => {
      const logs = app.get<Connection>(getConnectionToken()).collection('push_notification_logs');
      await logs.deleteMany({});
      book.refuse = 'Insufficient funds';
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await passes('10:32:00', 2);
      const titles = async () => {
        await app.get(TradeAlertService).check(Date.now());
        await app.get(TradeAlertService).check(Date.now());
        await new Promise((done) => setTimeout(done, 300));
        return (await logs.find().toArray()).map((row) => row.title as string);
      };
      await trades.updateOne({}, { $set: { exitRequested: true } });
      expect(await titles()).toEqual([]);
      await trades.updateOne({}, { $set: { exitRequested: false } });
      expect(await titles()).toEqual(['Order refused: NIFTY CE']);
    });

    it('gives up after three unfilled orders', async () => {
      book.autoFill = false;
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await run(ist('10:32:00'));
      expect(await only()).toMatchObject({ status: 'WAITING', liveStep: 'ENTERING' });
      await run(ist('10:32:10'));
      expect(book.orders[0].orderStatus).toBe('PENDING');
      for (let i = 0; i < 60; i += 1) await run(ist('10:32:16') + i);
      expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'NOT_FILLED', liveError: expect.stringMatching(/3 orders were sent and none was filled/) });
      expect(book.orders.map((order) => order.orderStatus)).toEqual(['CANCELLED', 'CANCELLED', 'CANCELLED']);
    });

    it('shows the broker\'s reason when it refuses the order', async () => {
      book.refuse = 'Static IP not whitelisted';
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await passes('10:32:00', 2);
      expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'ORDER_REJECTED', liveError: expect.stringMatching(/Static IP/) });
    });

    it.each([
      ['DH-905', 403, /Invalid IP.*Add the static IP/], ['DH-911', 400, /Invalid IP/], ['DH-901', 401, /Invalid IP/],
    ])('keeps the broker\'s reason of a refusal (%s, HTTP %s) and shows it on the page', async (code, status, reason) => {
      Object.assign(book, { refuse: 'Invalid IP', refuseCode: code, refuseStatus: status });
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      for (let i = 0; i < 40; i += 1) await run(ist('10:32:00') + i).catch(() => undefined);
      expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'ORDER_REJECTED', liveError: expect.stringMatching(reason) });
      await trades.updateOne({}, { $set: { tradingDay: new Date().toISOString().slice(0, 10) } }); // the tests use a fixed day
      const { refused } = (await call('GET', '/india/overview')).body;
      expect(refused).toEqual([expect.objectContaining({ exitReason: 'ORDER_REJECTED', underlying: 'NIFTY', liveError: expect.stringMatching(reason) })]);
      expect(refused[0].orders).toBeUndefined();
    });

    describe('when the broker takes only prices in a range', () => {
      const start = async () => {
        expect((await goLive()).status).toBe(200);
        await run(ist('10:30:03'));
        dhan.prices.IDX_I[13] = 25031;
      };

      it('sends the entry again at the highest price allowed', async () => {
        await start();
        book.range = [80.02, 101.03];
        await passes('10:32:00', 4);
        expect(book.outOfRange[0]).toBe(102);
        expect(book.of('LIMIT').map((order: BookOrder) => order.price)).toEqual([101]);
        expect(await only()).toMatchObject({ status: 'OPEN', quantity: 130 });
      });

      it('places the stop at the lowest price allowed, without moving its trigger, and sells in the range', async () => {
        await start();
        await passes('10:32:00', 2);
        const { trigger, price } = brokerStop(100, (await only()).riskPoints!);
        book.range = [price + 0.02, 120];
        await passes('10:32:02', 4);
        expect(book.of('STOP_LOSS')).toHaveLength(1);
        expect(book.of('STOP_LOSS')[0]).toMatchObject({ triggerPrice: trigger, price: toTick(price + 0.02, 'up'), orderStatus: 'PENDING' });
        expect((await only()).liveError).toBe(''); // the refusal is over
        book.range = [99.01, 120];
        dhan.prices.IDX_I[13] = 24900; // the strategy's SL
        await passes('10:33:00', 6);
        expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'STOP_LOSS' });
        expect(book.of('LIMIT').at(-1)).toMatchObject({ transactionType: 'SELL', price: 99.05 });
      });

      it('does not raise the trigger when even that is too low: the engine sells, the stop is tried once a minute', async () => {
        await start();
        await passes('10:32:00', 2);
        const { trigger } = brokerStop(100, (await only()).riskPoints!);
        book.range = [trigger + 1, 120];
        await passes('10:32:02', 30);
        expect(book.of('STOP_LOSS')).toHaveLength(0);
        expect(book.outOfRange).toHaveLength(1);
        expect(await only()).toMatchObject({ status: 'OPEN', liveStep: 'HOLDING', liveError: expect.stringMatching(/still sells at the SL/) });
      });

      it('reads the range from the broker\'s words', () => {
        expect(priceRange('Limit Price Out Of Range, Price Should Be In Range 25.12 - 37.68.')).toEqual({ low: 25.12, high: 37.68 });
        expect(priceRange('Invalid IP')).toBeUndefined();
        expect(intoRange(25.1, { low: 25.12, high: 37.68 })).toBe(25.15);
        expect(intoRange(40, { low: 25.12, high: 37.68 })).toBe(37.65);
      });
    });

    describe('test order', () => {
      it('goes again at the lowest price the broker takes', async () => {
        Object.assign(book, { autoFill: false, range: [105.02, 130] });
        expect(await test()).toMatchObject({ ok: true });
        expect(book.orders.map((order) => order.price)).toEqual([105.05]);
      });

      const body = { underlying: 'NIFTY', optionType: 'CE' as const, confirm: true };
      const test = (now = ist('10:32:00'), input = body) => app.get(OrderTestService).run(OWNER, input, now);
      const names = (result: OrderTestResult) => result.steps.map((step) => `${step.ok ? '+' : '-'}${step.name}`);
      const upToPrice = ['+Live trading allowed', '+Broker login', '+Market open', '+Option price'];

      it('sends one lot far below the price, cancels it, and saves no trade', async () => {
        book.autoFill = false;
        const result = await test();
        expect(result).toMatchObject({ ok: true, attention: false });
        expect(names(result)).toEqual([...upToPrice, '+Order sent', '+Order cancelled']);
        expect(book.orders).toHaveLength(1);
        expect(book.orders[0]).toMatchObject({ transactionType: 'BUY', orderType: 'LIMIT', quantity: 65, orderStatus: 'CANCELLED', productType: 'INTRADAY' });
        expect(Number(book.orders[0].price)).toBeCloseTo(0.85 * dhan.prices.NSE_FNO[book.orders[0].securityId as unknown as number], 2);
        expect(await trades.countDocuments()).toBe(0);
      });

      it('shows the reason when the broker refuses it', async () => {
        Object.assign(book, { refuse: 'Invalid IP', refuseCode: 'DH-905' });
        const result = await test();
        expect(names(result)).toEqual([...upToPrice, '-Order sent']);
        expect(result.steps.at(-1)!.detail).toMatch(/Invalid IP.*Add the static IP/);
        expect(result.attention).toBe(false);
      });

      it('finds and cancels the order when the broker\'s answer was lost', async () => {
        Object.assign(book, { autoFill: false, dropReply: true });
        expect(await test()).toMatchObject({ ok: true });
        expect(book.orders.map((order) => order.orderStatus)).toEqual(['CANCELLED']);
      });

      it('warns when the order was filled all the same', async () => {
        const result = await test();
        expect(result).toMatchObject({ ok: false, attention: true });
        expect(result.steps.at(-1)!.detail).toMatch(/was filled: 65 bought/);
      });

      it('sends nothing without confirmation, live access, a valid login or an open market', async () => {
        await expect(test(undefined, { ...body, confirm: false })).rejects.toThrow(/Confirm/);
        expect(names(await test(ist('16:00:00')))).toEqual(['+Live trading allowed', '+Broker login', '-Market open']);
        await accounts.updateOne({}, { $set: { tokenExpiresAt: new Date(Date.now() - 1000) } });
        expect(names(await test())).toEqual(['+Live trading allowed', '-Broker login']);
        liveServer('off');
        const { status, body: refused } = await call('POST', '/india/account/test-order', body);
        expect(status).toBe(201);
        expect(names(refused)).toEqual(['-Live trading allowed']);
        expect((await call('POST', '/india/account/test-order', { ...body, optionType: 'XX' })).status).toBe(400);
        expect(book.orders).toHaveLength(0);
      });
    });

    it('finds an order by its tag when the broker\'s answer was lost, and never sends it twice', async () => {
      book.dropReply = true;
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await run(ist('10:32:00'));
      expect((await only()).orders![0]).toMatchObject({ status: 'SENDING' });
      await passes('10:32:01', 2);
      expect(await only()).toMatchObject({ status: 'OPEN', entryPrice: 100 });
      expect(book.of('LIMIT')).toHaveLength(1);
    });

    it('sells live trades and buys no more when the daily loss limit is reached', async () => {
      expect((await call('PATCH', '/india/account/live', { maxDailyLoss: 500 })).status).toBe(200);
      await holdLive();
      dhan.prices.NSE_FNO[102] = 95; // 130 x -5 = -650
      await passes('10:40:00', 6);
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'DAILY_LOSS_LIMIT', pnl: -650 });
      expect((await accounts.findOne().lean())!.liveHaltedDay).toBe('2026-12-16');
      expect((await call('GET', '/india/overview')).body.live).toMatchObject({ haltedToday: false }); // the real day is another
    });

    it('stop all: a working live buy is cancelled at the broker, not just forgotten', async () => {
      book.autoFill = false;
      expect((await goLive()).status).toBe(200);
      await run(ist('10:30:03'));
      dhan.prices.IDX_I[13] = 25031;
      await run(ist('10:32:00'));
      expect((await call('POST', '/india/stop-all')).status).toBe(201);
      expect(await only()).toMatchObject({ status: 'WAITING', liveStep: 'ENTERING', exitRequested: true });
      await passes('10:32:01', 2);
      expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'NOT_FILLED' });
      expect(book.orders[0].orderStatus).toBe('CANCELLED');
    });

    it('a live strategy makes no setup when live trading is switched off on the server', async () => {
      expect((await goLive()).status).toBe(200);
      liveServer('off');
      await run(ist('10:30:03'));
      expect(await trades.countDocuments()).toBe(0);
      expect((await deployments.findOne().lean())!.lastError).toMatch(/Live trading is not open/);
    });
  });

  describe('the same setup for every customer', () => {
    /** The owner's setup is waiting; the customer's strategy already looked at that candle and has nothing. */
    const missed = async (extra: Partial<Deployment> = {}) => {
      jest.spyOn(worker.get(IndiaAccessService), 'check').mockResolvedValue(true);
      const { _id, ...account } = (await accounts.findOne({ ownerId: OWNER }).lean())!;
      await accounts.create({ ...account, ownerId: CUSTOMER, clientId: '2000' });
      await run(ist('10:30:03'));
      expect(await trades.countDocuments({ ownerId: OWNER, status: 'WAITING' })).toBe(1);
      await deployments.create({
        ownerId: CUSTOMER, strategyId: 'BULLISH_ENGULFING', underlying: 'NIFTY', timeframe: 15, lots: 4, slBufferPoints: 8, enabled: true,
        lastBarTime: ist('10:15:00'), ...extra,
      });
    };
    const theirs = () => trades.find({ ownerId: CUSTOMER }).lean().exec();
    afterEach(() => jest.restoreAllMocks());

    it('is added while it waits, with the customer\'s own lots and SL buffer, and only once', async () => {
      await missed();
      await run(ist('10:31:00'), CUSTOMER);
      const own = (await trades.findOne({ ownerId: OWNER }).lean())!;
      const [first] = await theirs();
      expect(first).toMatchObject({ status: 'WAITING', mode: 'PAPER', lots: 4, side: 'BUY', barTime: own.barTime, spotEntry: own.spotEntry });
      expect(first.spotStop).toBe(own.spotStop - 3);
      for (let i = 0; i < 5; i += 1) await Promise.all([run(ist('10:31:20') + i * 11, CUSTOMER), run(ist('10:31:20') + i * 11)]);
      expect(await theirs()).toHaveLength(1);
      expect(await trades.countDocuments({ ownerId: OWNER })).toBe(1);
      dhan.prices.IDX_I[13] = 25036;
      await run(ist('10:33:00'), CUSTOMER);
      expect((await theirs()).map((trade) => trade.status)).toEqual(['OPEN']);
    });

    it('is not made again after the customer cancelled it or the broker refused it', async () => {
      await missed();
      await run(ist('10:31:00'), CUSTOMER);
      await trades.updateOne({ ownerId: CUSTOMER }, { $set: { status: 'CANCELLED', exitReason: 'MANUAL' } });
      await run(ist('10:31:20'), CUSTOMER);
      expect((await theirs()).map((trade) => trade.status)).toEqual(['CANCELLED']);
    });

    it('is not added once the index is at the entry, or was there since', async () => {
      await missed();
      dhan.prices.IDX_I[13] = 25036;
      await run(ist('10:31:00'), CUSTOMER);
      expect(await theirs()).toEqual([]);
      dhan.prices.IDX_I[13] = 25010;
      dhan.candles[5] = [ist('10:30:00'), 25025, 25040, 25005, 25010];
      await run(ist('10:31:20'), CUSTOMER);
      expect(await theirs()).toEqual([]);
    });

    it('is not added to a stopped strategy, or to a live one where live is closed', async () => {
      await missed({ enabled: false });
      await run(ist('10:31:00'), CUSTOMER);
      await deployments.updateOne({ ownerId: CUSTOMER }, { $set: { enabled: true, mode: 'LIVE' } });
      await run(ist('10:31:20'), CUSTOMER);
      expect(await theirs()).toEqual([]);
    });

    it('waits while an earlier trade of a one-at-a-time strategy runs, and says so', async () => {
      const setting = { strategyId: 'OPENING_RANGE_MIDPOINT', underlying: 'NIFTY', timeframe: 5, slBufferPoints: 0, enabled: true };
      await deployments.updateOne({ ownerId: OWNER }, { $set: { ...setting, lastBarTime: ist('09:25:00') } });
      dhan.candles = ORR_PATTERN.slice(0, 4).map(([time, ...prices]) => [ist(`${time}:00`), ...prices]);
      dhan.prices.IDX_I[13] = 25035;
      jest.spyOn(worker.get(IndiaAccessService), 'check').mockResolvedValue(true);
      const { _id, ...account } = (await accounts.findOne({ ownerId: OWNER }).lean())!;
      await accounts.create({ ...account, ownerId: CUSTOMER, clientId: '2000' });
      await run(ist('09:35:03'));
      expect(await only()).toMatchObject({ status: 'WAITING', entryType: 'LIMIT', spotEntry: 25020 });
      const row = await deployments.create({ ...setting, ownerId: CUSTOMER, lots: 1, lastBarTime: ist('09:30:00') });
      const { _id: _own, orders: _none, ...setup } = await only();
      await trades.create({
        ...setup, ownerId: CUSTOMER, deploymentId: String(row._id), barTime: ist('09:20:00'), status: 'OPEN', lots: 1, quantity: 65,
        spotStop: 24000, spotTarget: 26000, optionSegment: 'NSE_FNO', optionId: '102', optionType: 'CE', expiry: '2099-12-29', entryPrice: 100,
      });
      const note = async () => (await deployments.findById(row._id).lean())!.note ?? '';
      await run(ist('09:36:00'), CUSTOMER);
      expect(await theirs()).toHaveLength(1);
      expect(await note()).toMatch(/one trade at a time/);
      await trades.updateOne({ ownerId: CUSTOMER }, { $set: { status: 'CLOSED', exitAt: new Date(ist('09:36:05') * 1000) } });
      await run(ist('09:36:20'), CUSTOMER);
      expect((await theirs()).map((trade) => trade.status).sort()).toEqual(['CLOSED', 'WAITING']);
      expect(await note()).toBe('');
    });
  });

  describe('billing', () => {
    const start = async (id: string) =>
      call('PATCH', `/india/deployments/${id}`, { enabled: true }, CUSTOMER, 'admin');
    const forgetPlan = () =>
      (worker.get(IndiaAccessService) as unknown as { cache: Map<string, unknown> }).cache.clear();
    const subscriptions = () => app.get<Connection>(getConnectionToken()).collection('subscriptions');
    let id: string;

    beforeEach(async () => {
      forgetPlan();
      await subscriptions().deleteMany({});
      await Promise.all([deployments.deleteMany({}), accounts.deleteMany({})]);
      await call('POST', '/india/account', { brokerId: 'dhan', clientId: '2', accessToken: 'customer-token' }, CUSTOMER, 'admin');
      id = (await call('POST', '/india/deployments', {
        strategyId: 'BULLISH_ENGULFING', underlying: 'NIFTY', timeframe: 15, lots: 2, slBufferPoints: 5,
      }, CUSTOMER, 'admin')).body._id;
    });

    it('is not part of the free trial or of any forex plan, also when plan checks are off', async () => {
      const billing = app.get(BillingService);
      expect(billing.featureAccessEnforced()).toBe(false);
      const refused = await start(id);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('PLAN_FEATURE_REQUIRED');
      for (const plan of ['starter', 'pro', 'nexus']) {
        await billing.selectPlan(CUSTOMER, plan);
        expect((await start(id)).status).toBe(403);
      }
      // A plan saved before feature lists existed grants every forex feature, but not India.
      const plans = app.get<Connection>(getConnectionToken()).collection('billing_plans');
      const { featureAccess } = (await plans.findOne({ planId: 'nexus' }))!;
      await plans.updateOne({ planId: 'nexus' }, { $set: { featureAccess: null } });
      expect((await billing.getSubscription(CUSTOMER)).features).toContain('fusion_agent');
      expect((await start(id)).status).toBe(403);
      await plans.updateOne({ planId: 'nexus' }, { $set: { featureAccess } });
    });

    it('shows users without the plan what they can buy, once it is priced', async () => {
      const catalog = app.get(BillingPlanService);
      const overview = async () => (await call('GET', '/india/overview', undefined, CUSTOMER, 'admin')).body;
      expect((await overview()).offer).toEqual({ hasPaidPlan: false });
      await catalog.updatePlan('india', { active: true, priceMonthlyInr: 1499 });
      await catalog.updatePlan('india_addon', { active: true, priceMonthlyInr: 799 });
      try {
        const { planAllowed, offer, options } = await overview();
        expect(planAllowed).toBe(false);
        expect(offer).toMatchObject({
          plan: { id: 'india', priceMonthlyInr: 1499 }, addon: { id: 'india_addon', priceMonthlyInr: 799 }, hasPaidPlan: false,
        });
        expect(options.strategies.every((s: { summary?: string }) => Boolean(s.summary))).toBe(true);
      } finally {
        await catalog.updatePlan('india', { active: false, priceMonthlyInr: 0 });
        await catalog.updatePlan('india_addon', { active: false, priceMonthlyInr: 0 });
      }
    });

    it('starts with the India plan, and with the add-on on a forex plan', async () => {
      const billing = app.get(BillingService);
      const catalog = app.get(BillingPlanService);
      expect((await catalog.listPlans()).map((p) => p.id)).not.toContain('india'); // hidden until priced
      expect((await catalog.listAddons()).map((p) => p.id)).not.toContain('india_addon');
      await catalog.updatePlan('india', { active: true });
      await catalog.updatePlan('india_addon', { active: true });
      await billing.selectPlan(CUSTOMER, 'india');
      expect((await billing.getSubscription(CUSTOMER)).limits).toEqual({ mt5Accounts: 0, strategies: 0 });
      expect((await start(id)).status).toBe(200);

      await billing.selectPlan(CUSTOMER, 'pro');
      expect((await start(id)).status).toBe(403);
      await billing.grantAddon(CUSTOMER, 'india_addon', { source: 'payment' });
      expect((await start(id)).status).toBe(200);
      // The bought add-on pauses when the forex plan ends.
      await subscriptions().updateOne({}, { $set: { currentPeriodEnd: new Date(Date.now() - 1000) } });
      expect((await start(id)).status).toBe(403);
      expect((await call('GET', '/india/overview', undefined, CUSTOMER, 'admin')).status).toBe(200);
    });

    it('says on the strategy why it trades nothing without the plan', async () => {
      await deployments.updateOne({}, { $set: { enabled: true } });
      const lastError = async () => (await call('GET', '/india/overview', undefined, CUSTOMER, 'admin')).body.deployments[0].lastError;
      (app.get(IndiaAccessService) as unknown as { cache: Map<string, unknown> }).cache.clear();
      expect(await lastError()).toMatch(/plan does not include India auto trade/);
      await deployments.updateOne({}, { $set: { enabled: false } });
      expect(await lastError()).toBe('');
    });

    it('opens nothing after the plan ends, but still closes what is open', async () => {
      const billing = app.get(BillingService);
      await app.get(BillingPlanService).updatePlan('india_addon', { active: true });
      await billing.selectPlan(CUSTOMER, 'pro');
      await billing.grantAddon(CUSTOMER, 'india_addon', { source: 'payment' });
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('10:00:00') } });
      const endPlan = async () => {
        await subscriptions().updateOne({}, { $set: { currentPeriodEnd: new Date(Date.now() - 1000) } });
        forgetPlan();
      };
      await open(CUSTOMER);
      await endPlan();
      dhan.prices.IDX_I[13] = 25141;
      await run(ist('11:00:05'), CUSTOMER);
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET' });

      await trades.deleteMany({});
      await deployments.updateOne({}, { $set: { lastBarTime: ist('10:00:00') } });
      await run(ist('10:30:03'), CUSTOMER);
      expect(await trades.countDocuments()).toBe(0);

      // A setup found before the plan ended is cancelled, not bought.
      await billing.selectPlan(CUSTOMER, 'pro');
      forgetPlan();
      dhan.prices.IDX_I[13] = 25000;
      await run(ist('10:30:03'), CUSTOMER);
      expect((await only()).status).toBe('WAITING');
      await endPlan();
      dhan.prices.IDX_I[13] = 25031;
      await run(ist('10:32:00'), CUSTOMER);
      expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'PLAN_ENDED' });
    });
  });

  it('finds the setup on the index, buys the ATM call and sells at the index target', async () => {
    await run(ist('10:30:03'));
    expect(await only()).toMatchObject({
      status: 'WAITING', side: 'BUY', spotEntry: 25030, spotStop: 24975, spotTarget: 25140, barTime: ist('10:15:00'),
    });

    dhan.prices.IDX_I[13] = 25029;
    await run(ist('10:31:00'));
    expect((await only()).status).toBe('WAITING');

    dhan.prices.IDX_I[13] = 25031;
    await run(ist('10:32:00'));
    // 25050 is nearest to 25031; 22 Dec is the nearest live expiry (15 Dec is over).
    expect(await only()).toMatchObject({
      status: 'OPEN', optionId: '102', optionType: 'CE', strike: 25050, expiry: '2026-12-22',
      quantity: 130, entryPrice: 100, spotAtEntry: 25031,
    });

    dhan.prices.IDX_I[13] = 25141;
    dhan.prices.NSE_FNO[102] = 155.5;
    await run(ist('11:00:05'));
    expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET', exitPrice: 155.5, pnl: 7215 });
    const overview = await call('GET', '/india/overview');
    expect(overview.body.totals).toEqual({ trades: 1, wins: 1, pnl: 7215 });
  });

  const open = async (ownerId = OWNER) => {
    await run(ist('10:30:03'), ownerId);
    dhan.prices.IDX_I[13] = 25031;
    await run(ist('10:32:00'), ownerId);
    expect((await only()).status).toBe('OPEN');
  };

  it('owner switch: a strategy that goes off buys nothing more; its open trade is followed to the target', async () => {
    const rules = worker.get(StrategyAccessService);
    const off = jest.spyOn(rules, 'of').mockResolvedValue({ owner: false, telegram: false, allows: () => false });
    try {
      await run(ist('10:30:03'));
      expect(await trades.countDocuments()).toBe(0);
      expect((await deployments.findOne().lean())!.lastError).toMatch(/switched off by the platform owner/);

      off.mockRestore();
      await deployments.updateOne({}, { $set: { lastBarTime: ist('10:00:00') } });
      await open();
      jest.spyOn(rules, 'of').mockResolvedValue({ owner: false, telegram: false, allows: () => false });
      dhan.prices.IDX_I[13] = 25141;
      dhan.prices.NSE_FNO[102] = 155.5;
      await run(ist('11:00:05'));
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET' });
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('owner switch: a customer without the strategy does not see it and cannot add it', async () => {
    const rules = app.get(StrategyAccessService);
    const users = app.get<Connection>(getConnectionToken()).collection('users');
    const config = app.get(ConfigService);
    config.set('INDIA_ACCESS', 'all');
    await rules.setCustomer(OWNER, CUSTOMER, { overrides: [{ key: 'INDIA:BULLISH_ENGULFING', enabled: false }] });
    try {
      const { body } = await call('GET', '/india/overview', undefined, CUSTOMER, 'user');
      const seen = body.options.strategies.map((one: { id: string }) => one.id);
      expect(seen).not.toContain('BULLISH_ENGULFING');
      expect(seen).toContain('BEARISH_ENGULFING');
      const add = await call('POST', '/india/deployments', {
        strategyId: 'BULLISH_ENGULFING', underlying: 'NIFTY', timeframe: 15, lots: 2, slBufferPoints: 5,
      }, CUSTOMER, 'user');
      expect(add).toMatchObject({ status: 403, body: { code: 'STRATEGY_OFF' } });
      const mine = (await call('GET', '/india/overview')).body.options.strategies.map((one: { id: string }) => one.id);
      expect(mine).toContain('BULLISH_ENGULFING');
    } finally {
      config.set('INDIA_ACCESS', 'admin');
      await users.updateOne({ _id: new Types.ObjectId(CUSTOMER) }, { $unset: { strategyOverrides: 1 } });
    }
  });

  it('sells when the index reaches the stop loss', async () => {
    await open();
    dhan.prices.IDX_I[13] = 24975;
    dhan.prices.NSE_FNO[102] = 70;
    await run(ist('10:40:00'));
    expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'STOP_LOSS', pnl: -3900 });
  });

  it('moves a trailing stop with the index and sells there', async () => {
    await deployments.updateOne({}, { $set: { trailStartR: 0.5, trailDistanceR: 0.5, trailRemoveTarget: true } });
    await open(); // entry 25030, stop 24975: R is 55 points
    expect(await only()).toMatchObject({ trailStartR: 0.5, trailDistanceR: 0.5, trailRemoveTarget: true });
    dhan.prices.IDX_I[13] = 25050;
    await run(ist('10:33:00'));
    expect((await only()).trailStop).toBeUndefined(); // 20 points is less than 0.5R
    dhan.prices.IDX_I[13] = 25150; // beyond the target, which was removed
    await run(ist('10:34:00'));
    expect(await only()).toMatchObject({ status: 'OPEN', trailStop: 25122.5 });
    dhan.prices.IDX_I[13] = 25130;
    await run(ist('10:35:00'));
    expect((await only()).trailStop).toBe(25122.5);
    dhan.prices.IDX_I[13] = 25120;
    dhan.prices.NSE_FNO[102] = 140;
    await run(ist('10:36:00'));
    expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'TRAILING_STOP', exitPrice: 140, pnl: 5200 });
    expect((await call('POST', '/india/deployments', {
      strategyId: 'HAMMER', underlying: 'NIFTY', timeframe: 15, lots: 1, slBufferPoints: 5, trailRemoveTarget: true,
    })).body.message).toMatch(/only be removed with a trailing stop/);
    expect((await call('POST', '/india/deployments', {
      strategyId: 'HAMMER', underlying: 'NIFTY', timeframe: 15, lots: 1, slBufferPoints: 5, trailStartR: 1,
    })).status).toBe(400);
  });

  it('changes the trailing stop of an added strategy and turns it off', async () => {
    const id = String((await deployments.findOne().lean())!._id);
    const patch = (body: Record<string, unknown>) => call('PATCH', `/india/deployments/${id}`, body);
    const on = { trailStartR: 0, trailDistanceR: 0.5, trailRemoveTarget: true };
    expect((await patch(on)).body).toMatchObject(on);
    await patch({ lots: 2 }); // another setting leaves it as it is
    expect(await deployments.findById(id).lean()).toMatchObject({ lots: 2, ...on });
    expect((await patch({ trailStartR: 1, trailDistanceR: 1 })).body).toMatchObject({ trailStartR: 1, trailDistanceR: 1, trailRemoveTarget: false });
    for (const wrong of [{ trailStartR: 1 }, { trailDistanceR: 1 }, { trailRemoveTarget: true }, { trailStartR: 1, trailDistanceR: 0 }]) {
      expect((await patch(wrong)).status).toBe(400);
    }
    expect((await patch({ trailDistanceR: null })).status).toBe(200);
    const off = await deployments.findById(id).lean();
    expect(off).toMatchObject({ trailRemoveTarget: false });
    expect(off).not.toHaveProperty('trailStartR');
    expect(off).not.toHaveProperty('trailDistanceR');
    await deployments.updateOne({ _id: id }, { $set: { strategyId: 'ICHIMOKU_CLOUD' } });
    expect((await patch({ trailStartR: 1, trailDistanceR: 1 })).body.message).toMatch(/trailing stop off/);
  });

  it.each([[1, undefined, 65], [2, 65, 130], [3, 65, 195]])('SL trail with %i lots: TP1 is halfway, whole lots are sold there and the stop goes to the entry', async (lots, sold, quantity) => {
    const id = String((await deployments.findOne().lean())!._id);
    expect((await call('PATCH', `/india/deployments/${id}`, { lots, slTrail: true })).body).toMatchObject({ slTrail: true });
    await open();
    expect(await only()).toMatchObject({ spotEntry: 25030, spotTarget1: 25085, spotTarget: 25140, quantity });
    dhan.prices.IDX_I[13] = 25086;
    dhan.prices.NSE_FNO[102] = 130;
    await run(ist('10:40:00'));
    const step = await only();
    expect(step).toMatchObject({ status: 'OPEN', target1Done: true });
    expect([step.target1Quantity, step.target1Price]).toEqual([sold, sold && 130]);
    const view = await call('GET', '/india/overview');
    expect(view.status).toBe(200);
    dhan.prices.IDX_I[13] = 25029;
    dhan.prices.NSE_FNO[102] = 99;
    await run(ist('10:50:00'));
    expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'BREAKEVEN', pnl: (sold ?? 0) * 30 - (quantity - (sold ?? 0)) });
    // Off again: as before.
    expect((await call('PATCH', `/india/deployments/${id}`, { slTrail: false })).body).toMatchObject({ slTrail: false });
    await trades.deleteMany({});
    await deployments.updateOne({}, { $set: { lastBarTime: ist('10:00:00') } });
    dhan.prices.IDX_I[13] = 25000;
    await run(ist('10:30:03'));
    expect((await only()).spotTarget1).toBeUndefined();
  });

  it('squares off at 15:15, and on the next day when the app was down', async () => {
    await open();
    await run(ist('15:14:59'));
    expect((await only()).status).toBe('OPEN');
    await run(ist('15:15:00'));
    expect((await only()).exitReason).toBe('SQUARE_OFF');

    await trades.updateMany({}, { $set: { status: 'OPEN' } });
    await run(ist('09:15:05', '2026-12-17'));
    expect((await only()).exitReason).toBe('LATE_SQUARE_OFF');
  });

  it('does not create the same setup twice, also after a restart', async () => {
    await run(ist('10:30:03'));
    await deployments.updateOne({}, { $set: { lastBarTime: ist('10:00:00') } });
    await run(ist('10:30:09'));
    expect(await trades.countDocuments()).toBe(1);
  });

  it('cancels a setup whose stop is touched before the entry', async () => {
    await run(ist('10:30:03'));
    dhan.prices.IDX_I[13] = 24970;
    await run(ist('10:35:00'));
    expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'INVALIDATED' });
  });

  it('never trades on old candles', async () => {
    dhan.candles = dhan.candles.slice(0, 5).map(([time, ...rest]) => [time - 86_400, ...rest]);
    await run(ist('10:30:03'));
    await run(ist('10:31:30'));
    expect(await trades.countDocuments()).toBe(0);
    expect((await deployments.findOne().lean())!.lastError).toMatch(/No fresh candle/);
  });

  it('keeps waiting when the option has no price', async () => {
    await run(ist('10:30:03'));
    dhan.prices.IDX_I[13] = 25031;
    dhan.prices.NSE_FNO = {};
    await run(ist('10:32:00'));
    expect((await only()).status).toBe('WAITING');
  });

  it('cancels a setup waiting for entry, one or all, and the strategy keeps running', async () => {
    await run(ist('10:30:03'));
    dhan.prices.NSE_FNO = {};
    await run(ist('10:32:00'));
    const id = String((await only())._id);
    expect((await call('POST', `/india/trades/${id}/cancel`, undefined, OTHER)).status).toBe(404);
    expect((await call('POST', '/india/positions/cancel-waiting', { mode: 'LIVE' })).body).toEqual({ ok: true, cancelled: 0, closing: 0 });
    expect((await call('POST', `/india/trades/${id}/cancel`)).body).toEqual({ ok: true, cancelled: 1, closing: 0 });
    expect(await only()).toMatchObject({ status: 'CANCELLED', exitReason: 'MANUAL' });
    expect((await call('POST', `/india/trades/${id}/cancel`)).status).toBe(404);
    expect((await call('GET', '/india/positions')).body.waiting).toEqual([]);
    expect((await deployments.findOne().lean())!.enabled).toBe(true);
    await trades.updateOne({ _id: id }, { $set: { status: 'WAITING' }, $unset: { exitReason: '' } });
    expect((await call('POST', '/india/positions/cancel-waiting', {})).body).toEqual({ ok: true, cancelled: 1, closing: 0 });
  });

  it('closes on request and stops everything with the kill switch', async () => {
    await open();
    expect((await call('POST', '/india/stop-all')).body).toEqual({ ok: true, closing: 1 });
    await run(ist('10:33:00'));
    expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'MANUAL' });
    expect((await deployments.findOne().lean())!.enabled).toBe(false);
  });

  it('positions: shows the open trade with its profit now and closes only the profitable or losing ones', async () => {
    await open();
    const entry = (await only()).entryPrice!;
    dhan.prices.NSE_FNO[102] = entry + 10;
    await run(ist('10:33:00'));

    const page = await call('GET', '/india/positions');
    expect(page.status).toBe(200);
    expect(page.body.waiting).toEqual([]);
    expect(page.body.open).toHaveLength(1);
    expect(page.body.open[0]).toMatchObject({
      mode: 'PAPER', contract: 'NIFTY 25050 CE', lots: 2, entryPrice: entry, lastPrice: entry + 10, points: 10, closing: false,
    });
    const quantity = page.body.open[0].quantity as number;
    expect(page.body.open[0].pnl).toBe(10 * quantity);
    // Capital = premium paid for the whole quantity; charges estimated for the buy and a sale at the price now.
    const row = page.body.open[0];
    expect(row.capital).toBe(Math.round(entry * quantity * 100) / 100);
    expect(row.charges).toBeGreaterThan(40);
    expect(row.netPnl).toBe(Math.round((row.pnl - row.charges) * 100) / 100);
    // HIGH: the best option price since the entry, on the whole quantity.
    expect(row).toMatchObject({ premiumHigh: entry + 10, highPoints: 10, highPnl: 10 * quantity });
    dhan.prices.NSE_FNO[102] = entry + 4;
    await run(ist('10:33:20'));
    expect((await call('GET', '/india/positions')).body.open[0]).toMatchObject({ points: 4, premiumHigh: entry + 10, highPoints: 10 });
    dhan.prices.NSE_FNO[102] = entry + 10;
    await run(ist('10:33:40'));
    expect(page.body.summary.openTotals).toEqual({ pnl: row.pnl, charges: row.charges, netPnl: row.netPnl, capital: row.capital });
    expect(page.body.summary).toMatchObject({ open: 1, profitable: 1, losing: 0, pnl: 10 * quantity, livePnl: 0 });

    expect((await call('POST', '/india/positions/close', { which: 'LOSS' })).body).toEqual({ ok: true, closing: 0 });
    expect((await call('POST', '/india/positions/close', { which: 'PROFIT', mode: 'LIVE' })).body).toEqual({ ok: true, closing: 0 });
    expect((await call('POST', '/india/positions/close', { which: 'WIN' })).status).toBe(400);
    expect((await call('POST', '/india/positions/close', { which: 'PROFIT' }, OTHER)).body).toEqual({ ok: true, closing: 0 });
    expect((await call('POST', '/india/positions/close', { which: 'PROFIT' })).body).toEqual({ ok: true, closing: 1 });
    expect((await call('GET', '/india/positions')).body.open[0].closing).toBe(true);
    // Already closing: not counted again.
    expect((await call('POST', '/india/positions/close', { which: 'PROFIT' })).body).toEqual({ ok: true, closing: 0 });
    await run(ist('10:34:00'));
    expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'MANUAL', pnl: 10 * quantity });

    // Closed today: in the Closed tab with its capital and charges (two orders: buy and sell).
    const now = jest.spyOn(Date, 'now').mockReturnValue(ist('15:00:00') * 1000);
    try {
      const after = (await call('GET', '/india/positions')).body;
      expect(after.open).toEqual([]);
      expect(after.closed).toHaveLength(1);
      expect(after.closed[0]).toMatchObject({ exitReason: 'MANUAL', pnl: 10 * quantity, points: 10, capital: row.capital });
      expect(after.closed[0].charges).toBeGreaterThan(40);
      expect(after.summary.closedTotals.netPnl).toBe(after.closed[0].netPnl);
      expect(after.summary.day.pnl).toBe(10 * quantity);
    } finally {
      now.mockRestore();
    }
    // Another day: not in today's closed list, but in the history.
    expect((await call('GET', '/india/positions')).body.closed).toEqual([]);
    const history = (query: string, user?: typeof OTHER) => call('GET', `/india/positions/history?${query}`, undefined, user);
    const day = 'from=2026-12-16&to=2026-12-16';
    const found = (await history(day)).body;
    expect(found).toMatchObject({ total: 1, page: 1, pages: 1, summary: { trades: 1, wins: 1, winRate: 100, pnl: 10 * quantity } });
    expect(found.rows[0]).toMatchObject({ tradingDay: '2026-12-16', exitReason: 'MANUAL', capital: row.capital });
    expect(found.days).toEqual([expect.objectContaining({ day: '2026-12-16', trades: 1, netPnl: found.summary.netPnl })]);
    expect(found.strategies).toHaveLength(1);
    expect((await history(`${day}&result=LOSS`)).body.total).toBe(0);
    expect((await history(`${day}&underlying=BANKNIFTY`)).body.total).toBe(0);
    expect((await history(`${day}&mode=LIVE`)).body.total).toBe(0);
    expect((await history(`${day}&mode=PAPER&underlying=NIFTY&result=PROFIT&strategyId=${found.rows[0].strategyId}`)).body.total).toBe(1);
    expect((await history('from=2026-12-15&to=2026-12-15')).body.total).toBe(0);
    expect((await history(day, OTHER)).body.total).toBe(0);
    expect((await history('from=2026-12-17&to=2026-12-16')).status).toBe(400);
    expect((await history('from=16-12-2026&to=2026-12-16')).status).toBe(400);
    expect((await history(`${day}&result=WIN`)).status).toBe(400);
    expect(found.insights).toMatchObject({ losses: 0, best: { id: found.rows[0].id }, daily: [expect.objectContaining({ day: '2026-12-16', trades: 1 })] });

    // The same trades as a CSV or PDF (base64), and the Telegram chats a report may go to.
    const csv = (await call('GET', `/india/positions/history/export?${day}&format=csv`)).body;
    expect(csv).toMatchObject({ filename: 'india-positions-2026-12-16.csv', mimeType: 'text/csv', trades: 1 });
    expect(Buffer.from(csv.data, 'base64').toString('utf8')).toContain(found.rows[0].contract);
    const pdf = (await call('GET', `/india/positions/history/export?${day}&format=pdf`)).body;
    expect(Buffer.from(pdf.data, 'base64').subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    expect((await call('GET', `/india/positions/history/export?${day}&format=xls`)).status).toBe(400);
    expect(Buffer.from((await call('GET', `/india/positions/history/export?${day}&format=csv`, undefined, OTHER)).body.data, 'base64').toString('utf8'))
      .not.toContain(found.rows[0].contract);
    expect((await call('GET', '/india/positions/report-chats')).body.chats).toEqual([]);
    // Never to a chat that is not the user's own.
    const sent = await call('POST', '/india/positions/history/telegram', { from: '2026-12-16', to: '2026-12-16', chatId: '-100123' });
    expect([400, 503]).toContain(sent.status);
  });

  it('keeps users apart, hides the token and refuses customers until access is opened', async () => {
    await open();
    const id = String((await only())._id);
    expect((await call('POST', `/india/trades/${id}/close`, undefined, OTHER)).status).toBe(404);
    expect((await call('GET', '/india/overview', undefined, OTHER)).body.active).toEqual([]);
    expect((await call('GET', '/india/overview', undefined, OWNER, 'user')).status).toBe(403);
    expect((await realFetch(`${base}/india/overview`)).status).toBe(401);
    expect(JSON.stringify((await call('GET', '/india/overview')).body)).not.toContain('secret-token');
    expect((await accounts.findOne().lean())!.tokenCipher).not.toContain('secret-token');
    expect((await call('DELETE', '/india/account')).status).toBe(409);
  });

  it('tells the apps to show the India menu to customers only when access is opened', async () => {
    const billing = app.get(BillingService);
    const config = app.get(ConfigService);
    expect((await billing.getSubscription(CUSTOMER)).indiaOpen).toBe(false);
    config.set('INDIA_ACCESS', 'all');
    try {
      expect((await billing.getSubscription(CUSTOMER)).indiaOpen).toBe(true);
      expect((await call('GET', '/india/overview', undefined, CUSTOMER, 'user')).status).toBe(200);
    } finally {
      config.set('INDIA_ACCESS', 'admin');
    }
  });

  describe('Opening Range Retest', () => {
    const setUp = async () => {
      await deployments.deleteMany({});
      dhan.candles = ORR_PATTERN.map(([time, ...prices]) => [ist(`${time}:00`), ...prices]);
      dhan.prices.IDX_I[13] = 25030;
      const created = await call('POST', '/india/deployments', {
        strategyId: 'OPENING_RANGE_RETEST', underlying: 'NIFTY', timeframe: 5, lots: 2, slBufferPoints: 0.1,
      });
      expect(created.status).toBe(201);
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: ist('09:30:00') } });
      await run(ist('09:40:03'));
      return String(created.body._id);
    };
    const at = async (time: string, index: number, option: number) => {
      dhan.prices.IDX_I[13] = index;
      dhan.prices.NSE_FNO[101] = option;
      await run(ist(time));
      return only();
    };

    it('waits with a limit order, sells half at TP1 and the rest at the entry', async () => {
      await setUp();
      expect(await only()).toMatchObject({
        status: 'WAITING', entryType: 'LIMIT', side: 'BUY', spotEntry: 25020, spotStop: 25009.9, spotTarget1: 25030.1, spotTarget: 25040.2,
      });
      // Already beyond both targets: a limit order keeps waiting.
      expect((await at('09:41:00', 25050, 140)).status).toBe('WAITING');
      expect(await at('09:42:00', 25020, 120)).toMatchObject({ status: 'OPEN', strike: 25000, quantity: 130, entryPrice: 120, target1Done: false });
      expect(await at('09:43:00', 25031, 126)).toMatchObject({ status: 'OPEN', target1Done: true, target1Quantity: 65, target1Price: 126, quantity: 130 });
      expect((await at('09:43:01', 25031, 127)).target1Price).toBe(126);
      expect(await at('09:44:00', 25019, 119)).toMatchObject({ status: 'CLOSED', exitReason: 'BREAKEVEN', exitPrice: 119, pnl: 325 });
      const { body } = await call('GET', '/india/overview');
      expect(body.history[0]).toMatchObject({ spotTarget1: 25030.1, target1Price: 126, target1Quantity: 65 });
    });

    it('sells the rest at TP2, and everything at the stop before TP1', async () => {
      await setUp();
      await at('09:42:00', 25020, 120);
      await at('09:43:00', 25031, 126);
      expect(await at('09:44:00', 25041, 131)).toMatchObject({ exitReason: 'TARGET', pnl: 1105 });
      await trades.deleteMany({});
      await setUp();
      await at('09:42:00', 25020, 120);
      const lost = await at('09:43:00', 25009, 110);
      expect(lost).toMatchObject({ exitReason: 'STOP_LOSS', pnl: -1300 });
      expect(lost.target1Price).toBeUndefined();
    });

    it('opens no second trade while one is open, and needs a new breakout after it', async () => {
      const id = await setUp();
      await at('09:42:00', 25020, 120);
      dhan.candles.push([ist('09:40:00'), 25030, 25031, 25015, 25018], [ist('09:45:00'), 25018, 25035, 25018, 25033], [ist('09:50:00'), 25033, 25034, 25019, 25028]);
      await run(ist('09:55:03'));
      expect(await trades.countDocuments()).toBe(1);
      await at('09:56:00', 25009, 110);
      await deployments.updateOne({ _id: id }, { $set: { lastBarTime: ist('09:45:00') } });
      await run(ist('09:56:30'));
      expect(await trades.countDocuments()).toBe(1);
      expect((await deployments.findOne().lean())!.lastBarTime).toBe(ist('09:50:00'));
    });

    it('refuses other timeframes, except in a backtest, and an odd number of lots', async () => {
      const id = await setUp();
      const create = (change: object) => call('POST', '/india/deployments', {
        strategyId: 'OPENING_RANGE_RETEST', underlying: 'SENSEX', timeframe: 5, lots: 2, slBufferPoints: 0.1, ...change,
      });
      expect((await create({ timeframe: 15 })).body.message).toMatch(/only on 5 min/);
      expect((await create({ lots: 3 })).body.message).toMatch(/2, 4, 6/);
      expect((await call('PATCH', `/india/deployments/${id}`, { lots: 1 })).status).toBe(400);
      // A backtest may use any timeframe.
      const backtest = await call('POST', '/india/backtests', {
        strategies: [{ strategyId: 'OPENING_RANGE_RETEST', timeframe: 15, slBufferPoints: 0.1 }], underlyings: ['NIFTY'], lots: 2, from: '2026-07-01', to: '2026-07-31',
      });
      expect(backtest.status).toBe(201);
      expect((await call('GET', `/india/backtests/${backtest.body._id}`)).body.items[0]).toMatchObject({ timeframe: 15 });
      await call('DELETE', `/india/backtests/${backtest.body._id}`);
    });

    it('tells the user about the entry, TP1 and the exit, once each', async () => {
      const forex = app.get<Connection>(getConnectionToken());
      await forex.collection('push_notification_logs').deleteMany({});
      const alerts = app.get(TradeAlertService);
      const seen = async (time: string) => {
        await alerts.check(ist(time) * 1000);
        await alerts.check(ist(time) * 1000 + 1000);
        await new Promise((done) => setTimeout(done, 300));
        return (await forex.collection('push_notification_logs').find().sort({ _id: 1 }).toArray()).map((row) => row.title as string);
      };
      await setUp();
      expect(await seen('09:41:00')).toEqual([]);
      const { optionSymbol } = await at('09:42:00', 25020, 120);
      const expected = [`Bought ${optionSymbol}`];
      expect(await seen('09:42:05')).toEqual(expected);
      await at('09:43:00', 25031, 126);
      expected.push(`TP1 hit: ${optionSymbol}`);
      expect(await seen('09:43:05')).toEqual(expected);
      await at('09:44:00', 25019, 119);
      expected.push(`Breakeven hit: ${optionSymbol}`);
      expect(await seen('09:44:05')).toEqual(expected);
      (alerts as unknown as { sent: Map<string, number> }).sent.clear(); // as after a restart
      expect(await seen('09:44:30')).toEqual(expected);
    });
  });

  it('trades BANKNIFTY with the PDH/PDL strategy only on expiry day', async () => {
    const atmOption = jest.spyOn(worker.get(DhanAdapter), 'atmOption');
    const before = ['2026-12-15'].map((day) => [ist('09:15:00', day), 25000, 25005, 24995, 25000]);
    // A breakout of a range that is above the high of the day before.
    dhan.candles = [...before, ...ORR_PATTERN.slice(0, 4).map(([time, ...prices]) => [ist(`${time}:00`), ...prices])];
    dhan.prices.IDX_I[25] = 25035;
    const setups = async (underlying: string, expiry: string | null) => {
      await Promise.all([trades.deleteMany({}), deployments.deleteMany({})]);
      (engine as unknown as { candleRetryAt: Map<string, number> }).candleRetryAt.clear();
      if (expiry) atmOption.mockResolvedValue({ expiry } as never);
      else atmOption.mockRejectedValue(new Error('no contracts'));
      const created = await call('POST', '/india/deployments', { strategyId: 'OPENING_RANGE_PREVIOUS_DAY', underlying, timeframe: 5, lots: 1, slBufferPoints: 0 });
      expect(created.status).toBe(201);
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: 0 } });
      await run(ist('09:35:03'));
      return trades.countDocuments();
    };
    try {
      expect(await setups('BANKNIFTY', '2026-12-29')).toBe(0);
      expect((await deployments.findOne().lean())!.lastBarTime).toBe(ist('09:30:00'));
      expect(await setups('BANKNIFTY', '2026-12-16')).toBe(1);
      expect(await setups('NIFTY', '2026-12-22')).toBe(1);
      // Expiry day not known yet: nothing is opened, and the same candle is tried again.
      expect(await setups('BANKNIFTY', null)).toBe(0);
      expect((await deployments.findOne().lean())!.lastBarTime).toBe(0);
      atmOption.mockResolvedValue({ expiry: '2026-12-16' } as never);
      await run(ist('09:35:09'));
      expect(await trades.countDocuments()).toBe(1);
    } finally {
      atmOption.mockRestore();
    }
  });

  describe('live and backtest', () => {
    /** One price for each minute, so the order of prices inside a minute cannot make a difference. */
    const walk = (day: string, seed: number, from: number) => {
      let state = seed;
      let price = from;
      return Array.from({ length: 375 }, (_, i) => {
        state = (state * 48271) % 2147483647;
        price = Math.round((price + (state / 2147483647 - 0.5) * 24) * 20) / 20;
        return { time: ist('09:15:00', day) + i * 60, open: price, high: price, low: price, close: price };
      });
    };

    beforeAll(() => {
      // Dhan's limit of one price request a second would make a whole day take minutes.
      (worker.get(DhanAdapter) as unknown as { waitTurn(): Promise<void> }).waitTurn = async () => undefined;
    });

    const trail = { trailStartR: 0.5, trailDistanceR: 0.5 };
    it.each([
      ['OPENING_RANGE_PREVIOUS_DAY', {}, ['TARGET', 'SQUARE_OFF']],
      ['OPENING_RANGE_MIDPOINT', {}, ['TARGET', 'SQUARE_OFF']],
      ['OPENING_RANGE_RETEST', {}, ['TARGET', 'SQUARE_OFF']],
      ['OPENING_RANGE_MIDPOINT', { ...trail, trailRemoveTarget: true }, ['TRAILING_STOP', 'SQUARE_OFF']],
      ['OPENING_RANGE_RETEST', trail, ['TRAILING_STOP', 'TARGET']],
      ['OPENING_RANGE_MIDPOINT', { targetR: 3 }, ['TARGET', 'SQUARE_OFF']],
      ['OPENING_RANGE_RETEST', { targetR: 1 }, ['TARGET', 'STOP_LOSS']],
      ['OPENING_RANGE_RETEST', { targetR: 4 }, ['TARGET', 'BREAKEVEN']],
      ['OPENING_RANGE_RETEST', { stopPoints: 20 }, ['TARGET', 'STOP_LOSS']],
      ['OPENING_RANGE_MIDPOINT', { stopPoints: 40, targetR: 2 }, ['TARGET', 'STOP_LOSS']],
      ['OPENING_RANGE_MIDPOINT', { slTrail: true }, ['TARGET', 'BREAKEVEN']],
      ['OPENING_RANGE_PREVIOUS_DAY', { slTrail: true, targetR: 2 }, ['TARGET', 'BREAKEVEN']],
      ['OPENING_RANGE_RETEST', { slTrail: true, targetR: 1 }, ['TARGET', 'BREAKEVEN']],
    ] as const)('make the same trades on the same day: %s %o', async (strategyId, settings, wanted) => {
      // The day before is quiet, so that breakouts are beyond it.
      const before = walk('2026-12-15', 7, 25000).map((bar) => ({ ...bar, open: 25000, high: 25005, low: 24995, close: 25000 }));
      const days = Array.from({ length: 300 }, (_, i) => {
        const today = walk('2026-12-16', 1_000_003 * (i + 1), 25000);
        const candles = groupMinutes([...before, ...today], 5);
        const expected = runDay(findStrategy(strategyId)!, { slBufferPoints: 0.1, ...settings }, candles, today, 5, '2026-12-16', 10, settings as Trail);
        const reasons = expected.flatMap(({ result }) => (result && result !== 'NO_DATA' ? [result.reason] : []));
        return { today, candles, expected, reasons };
      }).filter(({ reasons }) => reasons.length >= 2);
      // Busy days on which trades ended in each of these ways.
      const chosen = wanted.map((reason) => days.find(({ reasons }) => reasons.includes(reason)));
      expect(chosen).not.toContain(undefined);

      for (const { today, candles, expected } of chosen.map((day) => day!)) {
        await Promise.all([trades.deleteMany({}), deployments.deleteMany({})]);
        const created = await call('POST', '/india/deployments', { strategyId, underlying: 'NIFTY', timeframe: 5, lots: 2, slBufferPoints: 0.1, ...settings });
        expect(created.status).toBe(201);
        await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: 0 } });
        for (const bar of today) {
          dhan.prices.IDX_I[13] = bar.open;
          dhan.candles = candles.filter((row) => row.time <= bar.time).map((row) => [row.time, row.open, row.high, row.low, row.close]);
          for (const now of [bar.time + 3, bar.time + 30]) {
            await run(now);
            // The database stamps a cancelled setup with the computer's clock; here the day runs on its own clock.
            await trades.updateMany({ status: 'CANCELLED', lastPrice: null }, {
              $set: { updatedAt: new Date(now * 1000), lastPrice: 0 },
            }, { timestamps: false });
          }
        }
        const minute = (at?: Date) => at && Math.floor(at.getTime() / 60_000) * 60;
        const live = (await trades.find().sort({ barTime: 1 }).lean().exec()).map((row) => [
          row.barTime, row.side, row.spotEntry, row.spotStop, row.spotTarget, minute(row.entryAt), row.spotAtEntry,
          minute(row.target1At), minute(row.exitAt), row.entryAt && row.exitReason,
        ]);
        expect(live).toEqual(expected.map(({ setup, result }) => {
          const trade = result && result !== 'NO_DATA' ? result : null;
          return [
            setup.barTime, setup.side, setup.entry, setup.stopLoss, setup.target, trade?.entry.bar.time, trade?.entry.spot,
            trade?.partial?.bar.time, trade?.exit.bar.time, trade?.reason,
          ];
        }));
      }
    });
  });

  describe('backtest', () => {
    const input = {
      strategyId: 'BULLISH_ENGULFING', underlying: 'NIFTY', timeframe: 15, lots: 2, slBufferPoints: 5, from: '2026-06-01', to: '2026-06-30',
    };
    let backtests: Model<Backtest>;
    let process_: INestApplicationContext;
    const started: string[] = [];
    const queue = (change: object = {}, user = OWNER, role = 'super_admin') => {
      const { strategyId, timeframe, slBufferPoints, underlying, ...rest } = { ...input, ...change };
      return call('POST', '/india/backtests', { strategies: [{ strategyId, timeframe, slBufferPoints }], underlyings: [underlying], ...rest }, user, role);
    };
    /** A finished backtest with one item, with that item's fields and trades. */
    const view = async (id: string) => {
      const { body } = await call('GET', `/india/backtests/${id}`);
      expect(body.items).toHaveLength(1);
      expect(body.items[0].summary).toEqual(body.summary);
      const { body: { trades: list } } = await call('GET', `/india/backtests/${id}/trades/0`);
      return { body: { ...body.items[0], ...body, trades: list } };
    };
    /** What the worker and the separate process do, without starting a real process. */
    const work = async () => {
      const dispatcher = worker.get(BacktestDispatcher) as unknown as { nextCheck: number; tick(): Promise<void> };
      dispatcher.nextCheck = 0;
      started.length = 0;
      await dispatcher.tick();
      for (const id of started) await process_.get(BacktestRunner).run(id);
    };

    beforeAll(async () => {
      backtests = app.get(getModelToken(Backtest.name, INDIA_CONNECTION));
      const { IndiaBacktestModule } = await import('./india-backtest.module');
      process_ = await NestFactory.createApplicationContext(IndiaBacktestModule, { logger: false, abortOnError: false });
      expect(process_.get<Connection>(getConnectionToken()).port).toBe(mongo.instanceInfo!.port);
      process_.get(BacktestRunner).retryMs = 10;
      (worker.get(BacktestDispatcher) as unknown as { start(id: string): void }).start = (id) => { started.push(id); };
    });
    afterAll(() => process_?.close());
    beforeEach(async () => {
      await backtests.deleteMany({});
      dhan.rolling = [];
      dhan.flaky = 0;
      dhan.noOptions = false;
    });

    it('finds the same trade as the live engine and prices the strike it bought', async () => {
      dhan.flaky = 2; // a busy moment at the broker must not end the backtest
      const { status, body } = await queue();
      expect(status).toBe(201);
      await work();
      const { body: done } = await view(body._id);
      expect(done).toMatchObject({ status: 'DONE', progress: 100, lotSize: 65, summary: { setups: 1, trades: 1, noData: 0, wins: 1 } });
      expect(done.trades[0]).toMatchObject({
        spotEntry: 25030, spotStop: 24975, spotTarget: 25140, exitReason: 'TARGET', optionType: 'CE', strike: 25050, quantity: 130, entryPrice: 102,
      });
      expect(done.trades[0].stopPremium).toBeLessThan(102);
      expect(done.trades[0].targetPremium).toBeGreaterThan(102);
      // At the exit the 25050 strike is two steps below the money.
      expect(dhan.rolling.map((row) => row.strike)).toEqual(['ATM', 'ATM-2']);
      expect(dhan.rolling[0]).toMatchObject({ securityId: '13', expiryFlag: 'WEEK', drvOptionType: 'CALL', fromDate: BT_DAY, toDate: '2026-06-11' });
      const { exitPrice, charges, net } = done.trades[0];
      expect(exitPrice).toBeCloseTo(169.15, 2);
      expect(net).toBeCloseTo((exitPrice - 102) * 130 - charges, 1);
      expect(done.months).toEqual([{ month: '2026-06', trades: 1, net }]);
      const { body: list } = await call('GET', '/india/backtests');
      expect(list[0].summary.net).toBe(net);
      expect(list[0].trades).toBeUndefined();
      expect(await trades.countDocuments()).toBe(0);
    });

    it('sells half at the first target and counts both sales', async () => {
      const { body } = await queue({
        strategyId: 'OPENING_RANGE_RETEST', timeframe: 5, slBufferPoints: 0.1, from: '2026-07-01', to: '2026-07-31',
      });
      await work();
      const { body: done } = await view(body._id);
      expect(done).toMatchObject({ status: 'DONE', summary: { trades: 1, wins: 1, target1Hits: 1, exits: { TARGET: 1 } } });
      const [trade] = done.trades;
      expect(trade).toMatchObject({
        spotEntry: 25020, spotTarget1: 25030.1, spotTarget: 25040.2, strike: 25000, quantity: 130, points: 15.15,
        target1At: ist('09:41:00', ORR_DAY), exitAt: ist('09:42:00', ORR_DAY), exitReason: 'TARGET',
      });
      expect(trade.target1Price).toBeGreaterThan(106);
      expect(trade.target1Price).toBeLessThan(110);
      expect(trade.net).toBeCloseTo((trade.target1Price + trade.exitPrice) * 65 - trade.entryPrice * 130 - trade.charges, 1);
    });

    it('works without a broker on the server Upstox token, in index points', async () => {
      const token = (value: string) => [app, process_].forEach((one) => one.get(ConfigService).set('UPSTOX_ANALYTICS_TOKEN', value));
      const unit = async () => (await call('GET', '/india/backtests/unit')).body.unit;
      expect(await unit()).toBe('RUPEES');
      await accounts.deleteMany({});
      expect(await unit()).toBeNull();
      token('upstox-token');
      try {
        expect(await unit()).toBe('POINTS');
        expect((await queue({ from: '2021-12-31', to: '2022-01-31' })).status).toBe(400);
        const { _id: id } = (await queue()).body;
        await work();
        const { body } = await view(id);
        expect(body).toMatchObject({ status: 'DONE', unit: 'POINTS', summary: { trades: 1, noData: 0, wins: 1, net: 110, charges: 0 } });
        expect(body.trades[0]).toMatchObject({ points: 110, strike: 25050, exitReason: 'TARGET' });
        expect(body.trades[0].net).toBeUndefined();
        // Calculated prices of the 25050 call, six days before its expiry.
        const [{ quantity, entryPrice, exitPrice, charges, estimate, stopPremium, targetPremium }] = body.trades;
        expect(quantity).toBe(130);
        expect(entryPrice).toBeGreaterThan(150);
        expect(entryPrice).toBeLessThan(250);
        expect(exitPrice - entryPrice).toBeGreaterThan(45);
        expect(exitPrice - entryPrice).toBeLessThan(75);
        expect(stopPremium).toBeLessThan(entryPrice);
        expect(targetPremium).toBeCloseTo(exitPrice, -1);
        expect(charges).toBeGreaterThan(60);
        expect(estimate).toBeCloseTo((exitPrice - entryPrice) * 130 - charges, 1);
        expect(body).toMatchObject({ lotSize: 65, summary: { estimate, estimateDrawdown: 0 }, months: [{ estimate }] });
        expect(dhan.rolling).toEqual([]);
        expect(dhan.upstox.find((url) => url.includes('Nifty 50'))).toContain('/minutes/1/2026-06-18/2026-05-22');

        token('wrong');
        const failed = (await queue()).body._id;
        await work();
        expect((await call('GET', `/india/backtests/${failed}`)).body.error).toMatch(/Upstox.*Invalid token/);
      } finally {
        token('');
      }
    });

    it('refuses wrong dates and a second one at the same time; free without the plan', async () => {
      const message = async (change: object) => String((await queue(change)).body.message);
      expect(await message({ from: '2026-07-01' })).toMatch(/after the end/);
      expect(await message({ from: '2025-01-01' })).toMatch(/at most 1 year/);
      expect(await message({ from: '2019-01-01', to: '2019-02-01' })).toMatch(/last 5 years/);
      expect(await message({ from: '2099-01-01', to: '2099-01-02' })).toMatch(/before today/);
      expect(await message({ from: 'x' })).toMatch(/YYYY-MM-DD/);
      // No plan check: this customer is only stopped by the missing broker (the test has no Upstox token).
      expect((await queue({}, CUSTOMER, 'admin')).body).toMatchObject({ statusCode: 400, message: expect.stringMatching(/Connect your broker/) });
      expect((await queue({}, CUSTOMER, 'user')).status).toBe(403);
      expect((await queue()).status).toBe(201);
      expect((await queue()).status).toBe(409);
      await accounts.deleteMany({});
      expect(await message({})).toMatch(/Connect your broker/);
    });

    it('can be cancelled, is private, and can be deleted', async () => {
      const { _id: id } = (await queue()).body;
      expect((await call('GET', `/india/backtests/${id}`, undefined, OTHER)).status).toBe(404);
      expect((await call('DELETE', `/india/backtests/${id}`, undefined, OTHER)).status).toBe(404);
      await backtests.updateOne({ _id: id }, { $set: { status: 'RUNNING' } });
      const running = process_.get(BacktestRunner).run(id);
      await call('DELETE', `/india/backtests/${id}`);
      await running;
      expect((await call('GET', `/india/backtests/${id}`)).body.status).toBe('CANCELLED');
      expect((await queue()).status).toBe(201);
      await call('DELETE', `/india/backtests/${id}`);
      expect((await call('GET', `/india/backtests/${id}`)).status).toBe(404);
    });

    it('says why it failed, and runs again once when its process died', async () => {
      const { _id: id } = (await queue()).body;
      dhan.reject = '808';
      await work();
      expect((await call('GET', `/india/backtests/${id}`)).body).toMatchObject({ status: 'FAILED', error: expect.stringMatching(/808/) });

      dhan.reject = false;
      const next = (await queue()).body._id;
      const die = () => backtests.updateOne({ _id: next }, { $set: { status: 'RUNNING', heartbeatAt: new Date(Date.now() - 120_000) }, $max: { attempts: 1 } });
      await die();
      await work();
      expect(await backtests.findById(next).lean()).toMatchObject({ status: 'DONE', attempts: 2 });
      await backtests.updateOne({ _id: next }, { $set: { active: true } });
      await die();
      await work();
      expect(await backtests.findById(next).lean()).toMatchObject({ status: 'FAILED', active: false });
    });

    it('takes an SL in points for each index, and names it with the target', async () => {
      const body = {
        strategies: [{ strategyId: 'BULLISH_ENGULFING', timeframe: 15, slBufferPoints: 5, targetR: 2 }],
        underlyings: ['NIFTY', 'SENSEX'], lots: 2, from: '2026-06-01', to: '2026-06-30',
      };
      for (const stopPoints of [{ BANKNIFTY: 20 }, { NIFTY: 0.5 }, { NIFTY: -5 }, { NIFTY: '20' }, { NIFTY: 6000 }]) {
        expect((await call('POST', '/india/backtests', { ...body, stopPoints })).status).toBe(400);
      }
      expect((await call('POST', '/india/backtests', { ...body, stopPoints: { NIFTY: 20 } })).status).toBe(201);
      const [{ items }] = (await call('GET', '/india/backtests')).body;
      expect(items[0]).toMatchObject({ underlying: 'NIFTY', stopPoints: 20, targetR: 2 });
      expect(items[1]).not.toHaveProperty('stopPoints');
    });

    it('runs several strategies on several indices at once, with a result for each and for all together', async () => {
      const token = (value: string) => [app, process_].forEach((one) => one.get(ConfigService).set('UPSTOX_ANALYTICS_TOKEN', value));
      const single = { timeframe: 15, slBufferPoints: 5 };
      const body = {
        strategies: [
          { strategyId: 'BULLISH_ENGULFING', ...single }, { strategyId: 'BEARISH_ENGULFING', ...single },
          { strategyId: 'OPENING_RANGE_MIDPOINT', timeframe: 5, slBufferPoints: 0 },
        ],
        underlyings: ['NIFTY', 'SENSEX'], lots: 2, from: '2026-06-01', to: '2026-06-30',
      };
      const post = (change: object) => call('POST', '/india/backtests', { ...body, ...change });
      expect((await post({ strategies: [] })).status).toBe(400);
      expect((await post({ strategies: [body.strategies[0], body.strategies[0]] })).status).toBe(400);
      expect((await post({ strategies: [{ ...body.strategies[0], strategyId: 'X' }] })).status).toBe(400);
      expect((await post({ strategies: ['BULLISH_ENGULFING'] })).status).toBe(400);
      expect((await post({ underlyings: ['NIFTY', 'GOLD'] })).status).toBe(400);
      expect((await post({ underlyings: [] })).status).toBe(400);
      expect((await post({ strategies: [...body.strategies, { strategyId: 'OPENING_RANGE_RETEST', timeframe: 5, slBufferPoints: 0 }], lots: 3 })).body.message).toMatch(/2, 4, 6/);

      await accounts.deleteMany({});
      token('upstox-token');
      try {
        dhan.upstox = [];
        const { _id: id } = (await post({})).body;
        expect((await call('GET', '/india/backtests')).body[0].items).toHaveLength(6);
        await work();
        const { body: done } = await call('GET', `/india/backtests/${id}`);
        expect(done.status).toBe('DONE');
        expect(done.items.map((item: { strategyId: string; underlying: string; summary: { trades: number } }) => [item.strategyId, item.underlying, item.summary.trades])).toEqual([
          ['BULLISH_ENGULFING', 'NIFTY', 1], ['BULLISH_ENGULFING', 'SENSEX', 1], ['BEARISH_ENGULFING', 'NIFTY', 0],
          ['BEARISH_ENGULFING', 'SENSEX', 0], ['OPENING_RANGE_MIDPOINT', 'NIFTY', 0], ['OPENING_RANGE_MIDPOINT', 'SENSEX', 0],
        ]);
        expect(done.summary).toMatchObject({ trades: 2, wins: 2, net: 220 });
        // The test's instrument file has no SENSEX contracts, so there is no total in rupees.
        expect(done.items[0].summary.estimate).toBeGreaterThan(0);
        expect(done.items[1].summary.estimate).toBeUndefined();
        expect(done.summary.estimate).toBeUndefined();
        expect(done.trades).toBeUndefined();
        // Candles once for each index, not for each strategy.
        expect(dhan.upstox.filter((url) => url.includes('Nifty 50'))).toHaveLength(2);
        const list = await call('GET', `/india/backtests/${id}/trades/1`);
        expect(list.body.trades).toHaveLength(1);
        expect((await call('GET', `/india/backtests/${id}/trades/2`)).body.trades).toEqual([]);
        expect((await call('GET', `/india/backtests/${id}/trades/6`)).status).toBe(404);
        expect((await call('GET', `/india/backtests/${id}/trades/1`, undefined, OTHER)).status).toBe(404);
        const stored = app.get<Model<BacktestTrades>>(getModelToken(BacktestTrades.name, INDIA_CONNECTION));
        expect(await stored.countDocuments({ backtestId: id })).toBe(6);
        await call('DELETE', `/india/backtests/${id}`);
        expect(await stored.countDocuments({ backtestId: id })).toBe(0);
      } finally {
        token('');
      }
    });

    it('still shows a backtest from before a run could have several strategies', async () => {
      const summary = { trades: 1, net: 5 };
      const old = { ...input, ownerId: OWNER, status: 'DONE', active: false, unit: 'POINTS', summary, months: [], trades: [{ points: 5 }], lotSize: 65 };
      const id = String((await backtests.create(old as never))._id);
      const item = { strategyId: 'BULLISH_ENGULFING', underlying: 'NIFTY', timeframe: 15, slBufferPoints: 5, summary };
      expect((await call('GET', '/india/backtests')).body[0].items).toEqual([{ ...item, lotSize: 65 }]);
      expect(await view(id)).toMatchObject({ body: { ...item, trades: [{ points: 5 }] } });
    });

    it('shows trades without an option price apart from the totals', async () => {
      dhan.noOptions = true;
      const { _id: id } = (await queue()).body;
      await work();
      const { body } = await view(id);
      expect(body).toMatchObject({ status: 'DONE', summary: { setups: 1, trades: 0, noData: 1, net: 0 }, months: [] });
      expect(body.trades[0].net).toBeUndefined();
    });
  });

  describe('broker login reminders', () => {
    const logs = () => app.get<Connection>(getConnectionToken()).collection('push_notification_logs');
    const ms = (time: string, day?: string) => ist(time, day) * 1000;
    const endsAt = (time: string) => accounts.updateMany({}, { $set: { tokenExpiresAt: new Date(ms(time)) } });
    /** Sending is not awaited by the service, so give it a moment to be written. */
    const sent = async (...times: number[]) => {
      for (const time of times) await app.get(TokenReminderService).check(time);
      await new Promise((done) => setTimeout(done, 300));
      return (await logs().find().sort({ _id: 1 }).toArray()).map((row) => row.title as string);
    };

    beforeEach(async () => {
      await logs().deleteMany({});
      await app.get<Connection>(getConnectionToken()).collection('push_notification_dedup').deleteMany({});
    });

    it('come once before and once after the end, and again for the next login', async () => {
      await endsAt('10:40:00');
      expect(await sent(ms('08:30:00'))).toEqual([]);
      expect(await sent(ms('08:45:00'), ms('09:00:00'))).toEqual(['Dhan login ends at 10:40 am']);
      const both = ['Dhan login ends at 10:40 am', 'Dhan login has ended'];
      expect(await sent(ms('10:41:00'), ms('11:00:00'))).toEqual(both);
      expect((await logs().findOne({ kind: 'error' }))).toMatchObject({ href: '/india-auto-trade', source: 'broker' });
      await endsAt('12:00:00');
      expect(await sent(ms('11:00:00'))).toEqual([...both, 'Dhan login ends at 12:00 pm']);
    });

    it('wait for the morning of a weekday', async () => {
      await endsAt('03:00:00');
      expect(await sent(ms('02:00:00'), ms('03:05:00'), ms('09:00:00', '2026-12-19'))).toEqual([]);
      expect(await sent(ms('08:00:00'))).toEqual(['Dhan login has ended']);
    });

    it('come only while a strategy that may trade is running, or a trade is open', async () => {
      await open();
      await deployments.updateMany({}, { $set: { enabled: false } });
      await endsAt('10:40:00');
      expect(await sent(ms('09:00:00'))).toHaveLength(1);
      await trades.deleteMany({});
      expect(await sent(ms('10:41:00'))).toHaveLength(1);
      // Running, but the plan does not include India.
      await Promise.all([deployments, accounts].map((model) =>
        (model as Model<unknown>).updateMany({}, { $set: { ownerId: CUSTOMER, enabled: true } }, { strict: false })));
      expect(await sent(ms('10:42:00'))).toHaveLength(1);
    });
  });

  it('refuses a broker login that does not work', async () => {
    dhan.reject = true;
    const result = await call('POST', '/india/account', { brokerId: 'dhan', clientId: '1', accessToken: 'bad' });
    expect(result.status).toBe(400);
    expect(result.body.message).toMatch(/Invalid token/);
    const email = await call('POST', '/india/account', { brokerId: 'dhan', clientId: 'me@example.com', accessToken: 'x' });
    expect(email.body.message).toMatch(/only digits/);
    dhan.reject = '808';
    const mismatch = await call('POST', '/india/account', { brokerId: 'dhan', clientId: '1', accessToken: 'bad' });
    expect(mismatch.body.message).toMatch(/do not match.*808/);
  });

  describe('a Dhan account without the Data API plan', () => {
    const upstoxToken = (value: string) => [app, worker].forEach((one) => one.get(ConfigService).set('UPSTOX_ANALYTICS_TOKEN', value));
    const connect = (clientId = '1000') => call('POST', '/india/account', { brokerId: 'dhan', clientId, accessToken: 'free-token' });

    beforeEach(() => {
      dhan.reject = '806';
      dhan.upstox = [];
      dhan.upstoxPrices = { 'NSE_INDEX|Nifty 50': 25035 };
      dhan.past = [[ist('15:29:00', '2026-12-15'), 24990, 24990, 24990, 24990]];
      dhan.holidays = [];
      worker.get(UpstoxIndex).quoteAgeMs = 0;
    });
    afterEach(() => upstoxToken(''));

    it('cannot connect when the server has no prices of its own', async () => {
      const result = await connect();
      expect(result.status).toBe(400);
      expect(result.body.message).toMatch(/806/);
    });

    it('connects and paper trades on Upstox prices, also after the login has ended', async () => {
      upstoxToken('upstox-token');
      await accounts.deleteMany({});
      const connected = await connect();
      expect(connected.status).toBe(201);
      expect(connected.body).toMatchObject({ optionHistory: false, lastError: '' });
      expect((await connect('999')).body.message).toMatch(/do not match/);
      expect((await call('GET', '/india/backtests/unit')).body.unit).toBe('POINTS');
      const [broker] = (await call('GET', '/india/overview')).body.options.brokers;
      expect(broker.needsLogin).toBe(false);
      expect(broker.tokenSteps[0]).toMatch(/not needed/);

      await accounts.updateMany({}, { $set: { tokenExpiresAt: new Date(Date.now() - 1000) } });
      await deployments.deleteMany({});
      await call('POST', '/india/deployments', { strategyId: 'OPENING_RANGE_MIDPOINT', underlying: 'NIFTY', timeframe: 5, lots: 1, slBufferPoints: 0 });
      await deployments.updateOne({}, { $set: { enabled: true, lastBarTime: 0 } });
      // Each 5-minute candle as five one-minute candles.
      const minutes = ORR_PATTERN.slice(0, 4).flatMap(([time, open, high, low, close]) => Array.from({ length: 5 }, (_, i) => (
        [ist(`${time}:00`) + i * 60, ...(i ? [close, close, close, close] : [open, high, low, close])])));
      // The last minute is late: the candle is not finished, so it must not be used yet.
      dhan.live = minutes.slice(0, -1);
      // Yesterday's candles are not published yet, and it was no holiday.
      const yesterday = dhan.past;
      dhan.past = [[ist('15:29:00', '2026-12-14'), 24800, 24800, 24800, 24800]];
      await expect(run(ist('09:35:02'))).rejects.toThrow(/no NIFTY candles of 2026-12-15 yet/);
      dhan.past = yesterday;
      await run(ist('09:35:03'));
      expect(await trades.countDocuments()).toBe(0);
      expect((await deployments.findOne().lean())!.lastBarTime).toBe(0);
      dhan.live = [...minutes, [ist('09:35:00'), 25035, 25036, 25034, 25035]]; // and one still forming
      await run(ist('09:35:09'));
      expect(await only()).toMatchObject({ status: 'WAITING', barTime: ist('09:30:00'), spotEntry: 25020, spotStop: 25010, spotTarget: 25040 });

      dhan.upstoxPrices = { 'NSE_INDEX|Nifty 50': 25019, 'NSE_FO|101': 120 };
      await run(ist('09:36:00'));
      expect(await only()).toMatchObject({ status: 'OPEN', strike: 25000, optionId: '101', entryPrice: 120, spotAtEntry: 25019 });
      dhan.upstoxPrices = { 'NSE_INDEX|Nifty 50': 25041, 'NSE_FO|101': 131 };
      dhan.upstox = [];
      await run(ist('09:37:00'));
      expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'TARGET', exitPrice: 131, pnl: 715 });
      expect(dhan.upstox[0]).toContain('Nifty 50,NSE_FO|101');
      expect((await accounts.findOne().lean())!.lastError).toBe('');
    });

    it('looks for trades on the day after a holiday', async () => {
      upstoxToken('upstox-token');
      const upstox = worker.get(UpstoxIndex);
      (upstox as unknown as { past: Map<string, unknown> }).past.clear();
      dhan.past = [[ist('15:29:00', '2026-12-11'), 24990, 24990, 24990, 24990]]; // a Friday
      dhan.live = [];
      dhan.holidays = ['2026-12-15'];
      await expect(upstox.liveCandles('NIFTY', 1, ist('09:15:02'))).rejects.toThrow(/2026-12-14/);
      dhan.holidays = ['2026-12-14', '2026-12-15'];
      expect(await upstox.liveCandles('NIFTY', 1, ist('09:15:02'))).toHaveLength(1);
    });

    it('shares one price request between accounts', async () => {
      upstoxToken('upstox-token');
      const upstox = worker.get(UpstoxIndex);
      upstox.quoteAgeMs = 2_000;
      dhan.upstoxPrices = { a: 1, b: 2 };
      const [first, second] = await Promise.all([upstox.prices(['a', 'c']), upstox.prices(['a'])]);
      expect([...first]).toEqual([['a', 1]]); // no price for c
      expect([...second]).toEqual([['a', 1]]);
      await upstox.prices(['a']);
      expect(dhan.upstox).toHaveLength(1);
      expect([...await upstox.prices(['a', 'b'])]).toEqual([['a', 1], ['b', 2]]);
      expect(dhan.upstox).toHaveLength(2);
    });
  });

  describe('Login with Dhan', () => {
    const keys = (values: Record<string, string>) => {
      const config = app.get(ConfigService);
      for (const key of ['DHAN_API_KEY', 'DHAN_API_SECRET', 'DHAN_PARTNER_ID', 'DHAN_PARTNER_SECRET']) {
        config.set(key, values[key] ?? '');
      }
    };
    const begin = (clientId?: string) => call('POST', '/india/account/login', { brokerId: 'dhan', clientId });
    const finish = (user = OWNER) => call('POST', '/india/account/login/finish', { tokenId: 't 1' }, user);
    const login = async () => (await call('GET', '/india/overview')).body.options.brokers[0].login;

    beforeEach(async () => {
      dhan.logins = [];
      dhan.loginClient = '1000';
      await accounts.deleteMany({});
    });
    afterAll(() => keys({}));

    it('is off until keys are set', async () => {
      keys({});
      expect(await login()).toBeNull();
      expect((await call('GET', '/india/overview')).body.options.brokers[0].tokenSteps[0]).toContain('web.dhan.co');
      expect((await begin('1000')).status).toBe(400);
      expect(dhan.logins).toEqual([]);
    });

    it('connects the key owner, once, and only for the user who started it', async () => {
      keys({ DHAN_API_KEY: 'ak', DHAN_API_SECRET: 'as' });
      expect(await login()).toBe('client');
      expect((await begin()).body.message).toMatch(/client ID first/);
      expect((await begin('1000')).body).toEqual({ url: 'https://auth.dhan.co/login/consentApp-login?consentAppId=a-1' });
      expect((await finish(OTHER)).status).toBe(400);
      expect(dhan.logins).toHaveLength(1);
      const done = await finish();
      expect(done.body).toMatchObject({ brokerId: 'dhan', clientId: '1000' });
      expect(JSON.stringify(done.body)).not.toContain('otp-token');
      expect(dhan.logins[1]).toBe('https://auth.dhan.co/app/consumeApp-consent?tokenId=t%201');
      expect((await finish()).status).toBe(400);
    });

    it('refuses another Dhan account than the one entered', async () => {
      keys({ DHAN_API_KEY: 'ak', DHAN_API_SECRET: 'as' });
      await begin('1000');
      dhan.loginClient = '2000';
      expect((await finish()).body.message).toMatch(/different client ID/);
      expect(await accounts.countDocuments()).toBe(0);
    });

    it('uses partner keys for any customer', async () => {
      keys({ DHAN_API_KEY: 'ak', DHAN_API_SECRET: 'as', DHAN_PARTNER_ID: 'pi', DHAN_PARTNER_SECRET: 'ps' });
      expect(await login()).toBe('direct');
      expect((await begin()).body).toEqual({ url: 'https://auth.dhan.co/consent-login?consentId=c-1' });
      dhan.loginClient = '3000';
      expect((await finish()).body).toMatchObject({ clientId: '3000' });
      expect(dhan.logins[1]).toContain('/partner/consume-consent?tokenId=');
    });
  });
  describe('brokers set up in the owner console', () => {
    const kite: { sessions: string[]; user: string } = { sessions: [], user: 'ZX1234' };
    const fakeBrokers = (url: string, init?: RequestInit): Response | null => {
      if (url === 'https://api.kite.trade/session/token') {
        kite.sessions.push(String(init?.body));
        return Response.json({ status: 'success', data: { user_id: kite.user, access_token: 'kite-token' } });
      }
      if (url === 'https://api.kite.trade/user/profile') {
        const auth = new Headers(init?.headers).get('Authorization');
        return auth === 'token kk:kite-token'
          ? Response.json({ status: 'success', data: { user_id: kite.user } })
          : Response.json({ status: 'error', error_type: 'TokenException', message: 'bad' }, { status: 403 });
      }
      if (url.endsWith('/rest/secure/angelbroking/user/v1/getProfile')) {
        const headers = new Headers(init?.headers);
        return headers.get('Authorization') === 'Bearer angel-jwt' && headers.get('X-PrivateKey') === 'angel-key'
          ? Response.json({ status: true, message: 'SUCCESS', errorcode: '', data: { clientcode: 'A123' } })
          : Response.json({ status: false, message: 'Invalid Token', errorcode: 'AG8001', data: null });
      }
      return null;
    };
    const settings = (id: string, body: object, role = 'super_admin') => call('PUT', `/india/admin/brokers/${id}`, body, OWNER, role);
    const brokerIds = async () => ((await call('GET', '/india/overview')).body.options.brokers as Array<{ id: string }>).map((b) => b.id);
    let settingsModel: Model<{ brokerId: string; keysCipher: string }>;

    beforeAll(() => {
      settingsModel = app.get(getModelToken('BrokerSetting', INDIA_CONNECTION));
      global.fetch = (async (url: string, init?: RequestInit) => fakeBrokers(String(url), init) ?? fakeDhan(String(url), init)) as typeof fetch;
      for (const one of [app, worker]) one.get(ConfigService).set('UPSTOX_ANALYTICS_TOKEN', 'upstox-test');
    });
    afterAll(async () => {
      global.fetch = (async (url: string, init?: RequestInit) => fakeDhan(String(url), init)) as typeof fetch;
      for (const one of [app, worker]) one.get(ConfigService).set('UPSTOX_ANALYTICS_TOKEN', '');
      await settingsModel.deleteMany({});
      await app.get(BrokerSettingsService).reload();
    });
    const clear = async () => {
      await settingsModel.deleteMany({});
      await Promise.all([app, worker].map((one) => one.get(BrokerSettingsService).reload()));
    };
    beforeEach(async () => {
      kite.sessions = [];
      await clear();
    });
    afterEach(clear);

    it('is for the super admin only', async () => {
      expect((await call('GET', '/india/admin/brokers', undefined, OWNER, 'admin')).status).toBe(403);
      expect((await settings('zerodha', { enabled: true }, 'user')).status).toBe(403);
      const list = (await call('GET', '/india/admin/brokers')).body.brokers;
      expect(list.map((b: { id: string; enabled: boolean }) => [b.id, b.enabled])).toEqual([['dhan', true], ['zerodha', false], ['angelone', false]]);
    });

    it('shows customers only the brokers turned on', async () => {
      expect(await brokerIds()).toEqual(['dhan']);
      await settings('zerodha', { enabled: true });
      await settings('dhan', { enabled: false });
      // Dhan stays listed for the customer already connected to it, marked off.
      const brokers = (await call('GET', '/india/overview')).body.options.brokers as Array<{ id: string; enabled: boolean }>;
      expect(brokers.map((b) => [b.id, b.enabled])).toEqual([['dhan', false], ['zerodha', true]]);
      await accounts.deleteMany({});
      expect(await brokerIds()).toEqual(['zerodha']);
      expect((await call('POST', '/india/account/login', { brokerId: 'dhan', clientId: '1000' })).body.message).toMatch(/not offered/);
    });

    it('keeps secrets encrypted and never sends them back', async () => {
      const saved = await settings('zerodha', { enabled: true, keys: { apiKey: 'kk', apiSecret: 'very-secret' } });
      const zerodha = saved.body.brokers.find((b: { id: string }) => b.id === 'zerodha');
      expect(zerodha.loginReady).toBe(true);
      expect(zerodha.fields).toEqual([
        expect.objectContaining({ key: 'apiKey', saved: true, value: 'kk' }),
        expect.objectContaining({ key: 'apiSecret', saved: true, value: '' }),
      ]);
      expect(JSON.stringify(saved.body)).not.toContain('very-secret');
      expect(JSON.stringify(await settingsModel.find().lean())).not.toContain('very-secret');
      // A key left out keeps its value.
      await settings('zerodha', { keys: { apiKey: 'kk2' } });
      expect(app.get(BrokerSettingsService).key('zerodha', 'apiSecret')).toBe('very-secret');
      expect((await settings('zerodha', { keys: { nope: 'x' } })).status).toBe(400);
    });

    it('logs in with Zerodha, and the token ends at 6 AM', async () => {
      await settings('zerodha', { enabled: true, keys: { apiKey: 'kk', apiSecret: 'ks' } });
      const begin = await call('POST', '/india/account/login', { brokerId: 'zerodha' });
      expect(begin.body).toEqual({ url: 'https://kite.zerodha.com/connect/login?v=3&api_key=kk' });
      const done = await call('POST', '/india/account/login/finish', { request_token: 'rt1', status: 'success' });
      expect(done.status).toBe(400); // only the known login fields are accepted
      const finished = await call('POST', '/india/account/login/finish', { request_token: 'rt1' });
      expect(finished.body).toMatchObject({ brokerId: 'zerodha', clientId: 'ZX1234' });
      const checksum = require('node:crypto').createHash('sha256').update('kkrt1ks').digest('hex');
      expect(kite.sessions).toEqual([`api_key=kk&request_token=rt1&checksum=${checksum}`]);
      const account = (await accounts.findOne({ ownerId: OWNER }).lean())!;
      expect(account.tokenExpiresAt.getUTCHours() * 60 + account.tokenExpiresAt.getUTCMinutes()).toBe(30);
      expect(account.tokenCipher).not.toContain('kite-token');
    });

    it('logs in with Angel One from the token in the address', async () => {
      await settings('angelone', { enabled: true, keys: { apiKey: 'angel-key' } });
      expect((await call('POST', '/india/account/login', { brokerId: 'angelone' })).body)
        .toEqual({ url: 'https://smartapi.angelone.in/publisher-login?api_key=angel-key' });
      const finished = await call('POST', '/india/account/login/finish', { auth_token: 'angel-jwt', refresh_token: 'r', feed_token: 'f' });
      expect(finished.body).toMatchObject({ brokerId: 'angelone', clientId: 'A123' });
      expect((await call('POST', '/india/account/login/finish', { auth_token: 'angel-jwt' })).status).toBe(400); // used once
    });

    it('does not take a pasted token for a login-only broker', async () => {
      await settings('zerodha', { enabled: true, keys: { apiKey: 'kk', apiSecret: 'ks' } });
      const pasted = await call('POST', '/india/account', { brokerId: 'zerodha', clientId: 'ZX1234', accessToken: 'x' });
      expect(pasted.body.message).toMatch(/only with its login page/);
    });
  });
});
