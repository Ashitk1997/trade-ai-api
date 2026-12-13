/**
 * Integration check for the PROCESS_ROLES split and Telegram listener leases.
 * Part 1 (no DB): every background loop starts only in a process carrying its role.
 * Part 2 (real MongoDB, Telegram faked): one live listener per customer session across processes,
 * the owner cap, and refreshOwner in a non-telegram process. Never touches Telegram, MRPC or a broker.
 *
 *   npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false
 *   INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_roles node scripts/integration/process-roles.integration.cjs
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const mongoose = require('mongoose');

const uri = process.env.INTEGRATION_MONGODB_URI;
if (!uri || !/\/(tradeai_it|tradeai_di_check)[^/]*$/.test(uri)) {
  console.error('Set INTEGRATION_MONGODB_URI to a throwaway database named tradeai_it* (it will be dropped).');
  process.exit(2);
}
const dist = path.resolve(process.env.DIST_DIR || '.di-check-dist');
const req = (p) => require(path.join(dist, p));

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error && (error.stack || error.message)]);
  }
}

// A dependency stand-in: any property is itself, any call resolves to itself.
const deep = new Proxy(function stub() {}, {
  get: (_t, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => 1 : deep),
  apply: () => Promise.resolve(deep),
});

const LOOPS = [
  ['brokers/account-daily-min-profit.monitor.js', 'AccountDailyMinProfitMonitor', 'position-worker'],
  ['brokers/manual-profit-protect.monitor.js', 'ManualProfitProtectMonitor', 'position-worker'],
  ['telegram-group-signals/telegram-profit-protect.monitor.js', 'TelegramProfitProtectMonitor', 'position-worker'],
  ['telegram-group-signals/telegram-trail-sl.monitor.js', 'TelegramTrailSlMonitor', 'position-worker'],
  ['candlestick-strategies/candlestick-strategies.scheduler.js', 'CandlestickStrategiesScheduler', 'signal-worker'],
  ['india-candlestick-strategies/india-candlestick-scheduler.js', 'IndiaCandlestickScheduler', 'signal-worker'],
  ['news/news-alert.scheduler.js', 'NewsAlertScheduler', 'signal-worker'],
  ['news/news-sync.scheduler.js', 'NewsSyncScheduler', 'signal-worker'],
  ['fusion-agent/news/news.scheduler.js', 'FusionAgentNewsScheduler', 'signal-worker'],
  ['fusion-agent/alerts/alerts.scheduler.js', 'FusionAgentAlertsScheduler', 'signal-worker'],
  ['fusion-agent/market-data/market-data.scheduler.js', 'FusionAgentMarketDataScheduler', 'signal-worker'],
  ['telegram-group-signals/telegram-group-listener.service.js', 'TelegramGroupListenerService', 'telegram'],
];

async function timersStartedBy(Cls, roles) {
  const realInterval = global.setInterval;
  const realTimeout = global.setTimeout;
  let started = 0;
  const fake = () => { started += 1; return { unref() {}, ref() {} }; };
  global.setInterval = fake;
  global.setTimeout = (fn, ms) => (ms === 0 ? realTimeout(fn, 0) : fake());
  if (roles === undefined) delete process.env.PROCESS_ROLES;
  else process.env.PROCESS_ROLES = roles;
  try {
    const instance = Object.create(Cls.prototype);
    // Inject stand-ins for every constructor dependency the loop touches.
    const target = new Proxy(instance, {
      get: (t, key) => (key in t ? t[key] : deep),
    });
    try {
      await Cls.prototype.onModuleInit.call(target);
    } catch {
      started += 1; // it got past the role gate and tried to work
    }
    await new Promise((r) => realTimeout(r, 5));
    return started;
  } finally {
    global.setInterval = realInterval;
    global.setTimeout = realTimeout;
  }
}

// Part 1 runs real onModuleInit code against stand-ins; their background ticks may reject harmlessly.
process.on('unhandledRejection', () => undefined);

async function main() {
  const { processHasRole, parseProcessRoles } = req('modules/platform/process-roles.js');

  await check('processHasRole: unset or "all" means every role (today’s behaviour)', async () => {
    delete process.env.PROCESS_ROLES;
    assert.equal(processHasRole('telegram'), true);
    process.env.PROCESS_ROLES = 'all';
    assert.equal(processHasRole('position-worker'), true);
    process.env.PROCESS_ROLES = 'api,telegram';
    assert.equal(processHasRole('telegram'), true);
    assert.equal(processHasRole('position-worker'), false);
    assert.deepEqual(parseProcessRoles('api, bogus').unknown, ['bogus']);
    delete process.env.PROCESS_ROLES;
  });

  for (const [file, name, role] of LOOPS) {
    if (!name) continue;
    const Cls = req(file)[name];
    await check(`${name}: runs only with role "${role}"`, async () => {
      const other = role === 'api' ? 'signal-worker' : 'api';
      assert.equal(await timersStartedBy(Cls, other), 0, `started without ${role}`);
      assert.ok((await timersStartedBy(Cls, role)) > 0, `did not start with ${role}`);
      assert.ok((await timersStartedBy(Cls, undefined)) > 0, 'did not start with roles unset');
    });
  }

  await check('AutoTradeScheduler: strategies need execution-worker; bot polling needs telegram', async () => {
    const { AutoTradeScheduler } = req('auto-trade/auto-trade.scheduler.js');
    let repaired = 0;
    let polled = 0;
    const make = () => Object.assign(Object.create(AutoTradeScheduler.prototype), {
      autoTrade: { repairStaleSessions: async () => { repaired += 1; }, runEnabledSessions() {}, runCapitalGrowthSessions() {}, runDailyTelegramReports() {} },
      telegramCommands: { enabled: () => true, pollUpdates: async () => { polled += 1; } },
    });
    const realInterval = global.setInterval;
    const realTimeout = global.setTimeout;
    global.setInterval = () => ({ unref() {} });
    global.setTimeout = () => ({ unref() {} });
    try {
      process.env.PROCESS_ROLES = 'api';
      make().onModuleInit();
      process.env.PROCESS_ROLES = 'telegram';
      make().onModuleInit();
      process.env.PROCESS_ROLES = 'execution-worker';
      make().onModuleInit();
    } finally {
      global.setInterval = realInterval;
      global.setTimeout = realTimeout;
      delete process.env.PROCESS_ROLES;
    }
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(repaired, 1, 'strategy loop ran outside execution-worker');
    assert.equal(polled, 1, 'bot polling ran outside telegram');
  });

  await check('PositionSyncService: bootstraps MRPC position streams only with role "api"', async () => {
    const { PositionSyncService } = req('positions/position-sync.service.js');
    let boots = 0;
    const svc = Object.assign(Object.create(PositionSyncService.prototype), {
      bootstrapConnectedAccounts: async () => { boots += 1; },
    });
    process.env.PROCESS_ROLES = 'position-worker,execution-worker';
    svc.onModuleInit();
    assert.equal(boots, 0);
    process.env.PROCESS_ROLES = 'api';
    svc.onModuleInit();
    delete process.env.PROCESS_ROLES;
    svc.onModuleInit();
    assert.equal(boots, 2);
  });

  await check('PositionAccountCoordinator: no stream or REST sync from a worker process', async () => {
    const { PositionAccountCoordinator } = req('positions/position-account.coordinator.js');
    const calls = [];
    const sync = {
      startMonitoringForAccount: async (id) => { calls.push(['start', id]); },
      syncForOwner: async (o, id) => { calls.push(['sync', id]); },
      stopMonitoringForAccount: async () => undefined,
    };
    const coordinator = new PositionAccountCoordinator(sync, { get: () => undefined });
    process.env.PROCESS_ROLES = 'position-worker,signal-worker';
    coordinator.onAccountConnected('a1');
    coordinator.onTradeActivity('o1', 'a1');
    assert.equal(calls.length, 0);
    process.env.PROCESS_ROLES = 'api';
    coordinator.onAccountConnected('a1');
    coordinator.onTradeActivity('o1', 'a1');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(calls.length, 2);
    delete process.env.PROCESS_ROLES;
  });

  // ── Part 2: listener leases on a real MongoDB ────────────────────────────
  const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
  await conn.dropDatabase();
  const { LeaseLockService } = req('modules/platform/lease-lock.service.js');
  const { TelegramGroupListenerService } = req('telegram-group-signals/telegram-group-listener.service.js');
  const { TelegramUserLinkSchema } = req('telegram-group-signals/schemas/telegram-user-link.schema.js');
  const Links = conn.model('TelegramUserLink', TelegramUserLinkSchema);
  const owners = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
  await Links.collection.insertMany(owners.map((ownerId) => ({
    ownerId, status: 'connected', sessionCiphertext: 'x', sessionIv: 'x', sessionAuthTag: 'x',
  })));

  function fakeMtproto(label) {
    const clients = new Map();
    return {
      label,
      clients,
      getClient: async (ownerId) => {
        if (!clients.has(ownerId)) {
          clients.set(ownerId, {
            connected: true,
            handlers: new Set(),
            addEventHandler(cb) { this.handlers.add(cb); },
            removeEventHandler(cb) { this.handlers.delete(cb); },
          });
        }
        return clients.get(ownerId);
      },
    };
  }
  const edits = { enabled: () => false };
  const locksA = new LeaseLockService(conn);
  const locksB = new LeaseLockService(conn);
  await locksA.onModuleInit();
  const mtA = fakeMtproto('A');
  const mtB = fakeMtproto('B');
  const listenerA = new TelegramGroupListenerService(mtA, deep, deep, deep, deep, Links, edits, locksA);
  const listenerB = new TelegramGroupListenerService(mtB, deep, deep, deep, deep, Links, edits, locksB);
  const armedCount = (mt) => [...mt.clients.values()].filter((c) => c.handlers.size > 0).length;

  await check('without leases (default) both processes would arm: confirms leases are opt-in', async () => {
    delete process.env.TELEGRAM_LISTENER_LEASES;
    delete process.env.PROCESS_ROLES;
    await listenerA.bootstrapListeners();
    assert.equal(armedCount(mtA), 3);
    for (const o of owners) listenerA.disarm(String(o));
    assert.equal(armedCount(mtA), 0);
  });

  await check('with leases: process A arms all sessions, process B arms none', async () => {
    process.env.TELEGRAM_LISTENER_LEASES = 'true';
    await listenerA.bootstrapListeners();
    await listenerB.bootstrapListeners();
    assert.equal(armedCount(mtA), 3);
    assert.equal(armedCount(mtB), 0);
  });

  await check('lease handover: when A stops renewing, B takes over and A disarms on its next pass', async () => {
    const key = `telegram-listener:${owners[0]}`;
    await conn.collection('leaseLocks').updateOne({ _id: key }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await listenerB.bootstrapListeners();
    assert.equal(mtB.clients.get(String(owners[0]))?.handlers.size, 2, 'B should arm the expired session');
    await listenerA.bootstrapListeners();
    assert.equal(mtA.clients.get(String(owners[0])).handlers.size, 0, 'A should disarm it');
    assert.equal(armedCount(mtA), 2);
    assert.equal(armedCount(mtB), 1);
  });

  await check('refreshOwner in a process without the telegram role arms nothing', async () => {
    const mtC = fakeMtproto('C');
    const listenerC = new TelegramGroupListenerService(mtC, deep, deep, deep, deep, Links, edits, new LeaseLockService(conn));
    process.env.PROCESS_ROLES = 'api';
    await listenerC.refreshOwner(String(owners[1]));
    assert.equal(mtC.clients.size, 0);
    delete process.env.PROCESS_ROLES;
  });

  await check('owner cap: TELEGRAM_LISTENER_MAX_OWNERS limits armed sessions per process', async () => {
    delete process.env.TELEGRAM_LISTENER_LEASES;
    process.env.TELEGRAM_LISTENER_MAX_OWNERS = '2';
    const mtD = fakeMtproto('D');
    const listenerD = new TelegramGroupListenerService(mtD, deep, deep, deep, deep, Links, edits, undefined);
    await listenerD.bootstrapListeners();
    assert.equal(armedCount(mtD), 2);
    delete process.env.TELEGRAM_LISTENER_MAX_OWNERS;
  });

  delete process.env.TELEGRAM_LISTENER_LEASES;
  await conn.dropDatabase();
  await conn.close();
}

main()
  .catch((error) => results.push(['FAIL', 'harness', error && error.stack]))
  .finally(() => {
    for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      ${detail}` : ''}`);
    const failed = results.filter((r) => r[0] === 'FAIL').length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
