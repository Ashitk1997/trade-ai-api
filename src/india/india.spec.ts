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
import { PlatformModule } from '../modules/platform/platform.module';
import { IndiaAccessService } from './common/india-access.service';
import { EngineService } from './engine/engine.service';
import { BrokerAccount, Deployment, Trade } from './engine/schemas';
import { INDIA_CONNECTION } from './india-database.module';
import { IndiaWorkerService } from './india-worker.service';
import { IndiaModule } from './india.module';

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
  'NSE,D,104,OPTIDX,NIFTY,NIFTY 29 DEC 25050 CALL,65.0,2026-12-29,25050.0,CE',
].join('\n');

const dhan = { prices: {} as Record<string, Record<string, number>>, candles: [] as number[][], reject: false };
const realFetch = global.fetch;

function fakeDhan(url: string, init?: RequestInit): Response {
  if (url.includes('scrip-master')) return new Response(CSV);
  if (dhan.reject) return Response.json({ errorCode: 'DH-901', errorMessage: 'Invalid token' }, { status: 401 });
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
    });
    global.fetch = (async (url: string, init?: RequestInit) => fakeDhan(String(url), init)) as typeof fetch;
    app = await NestFactory.create(testApiModule(), { logger: false, abortOnError: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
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

  it('keeps India data out of the forex database and has no engine in the API', async () => {
    const names = (await app.get<Connection>(getConnectionToken()).listCollections()).map((c) => c.name);
    expect(names).not.toEqual(expect.arrayContaining(['trades']));
    expect(names).not.toEqual(expect.arrayContaining(['deployments']));
    expect(accounts.db.name).toBe('india_test');
    expect(() => app.get(EngineService, { strict: false })).toThrow();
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

  it('sells when the index reaches the stop loss', async () => {
    await open();
    dhan.prices.IDX_I[13] = 24975;
    dhan.prices.NSE_FNO[102] = 70;
    await run(ist('10:40:00'));
    expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'STOP_LOSS', pnl: -3900 });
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

  it('closes on request and stops everything with the kill switch', async () => {
    await open();
    expect((await call('POST', '/india/stop-all')).body).toEqual({ ok: true, closing: 1 });
    await run(ist('10:33:00'));
    expect(await only()).toMatchObject({ status: 'CLOSED', exitReason: 'MANUAL' });
    expect((await deployments.findOne().lean())!.enabled).toBe(false);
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

  it('refuses a broker login that does not work', async () => {
    dhan.reject = true;
    const result = await call('POST', '/india/account', { brokerId: 'dhan', clientId: '1', accessToken: 'bad' });
    expect(result.status).toBe(400);
    expect(result.body.message).toMatch(/Invalid token/);
  });
});
