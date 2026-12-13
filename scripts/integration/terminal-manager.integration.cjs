/**
 * Integration check for lease locks, the terminal registry and the terminal manager against a REAL
 * MongoDB, with MRPC faked. Never touches MRPC, Telegram or a broker.
 *
 * Usage (from trade-ai-api/, after compiling to .di-check-dist):
 *   npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false
 *   INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it node scripts/integration/terminal-manager.integration.cjs
 *
 * The database named in INTEGRATION_MONGODB_URI is DROPPED at start and end. Refuses to run without it.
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

const { LeaseLockService } = req('modules/platform/lease-lock.service.js');
const { TerminalRegistryService } = req('modules/terminals/terminal-registry.service.js');
const { TerminalManagerService } = req('modules/terminals/terminal-manager.service.js');
const { TerminalSessionSchema } = req('modules/terminals/schemas/terminal-session.schema.js');
const { TerminalUsageSegmentSchema } = req('modules/terminals/schemas/terminal-usage-segment.schema.js');
const { BrokerAccountSchema } = req('brokers/broker-account.schema.js');
const { MetaRpcTerminalNotFoundError } = req('brokers/metarpc.types.js');
const { registerTerminalLifecycle } = req('brokers/terminal-lifecycle.port.js');

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error && error.message]);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
  await conn.dropDatabase();
  const Sessions = conn.model('TerminalSession', TerminalSessionSchema);
  const Segments = conn.model('TerminalUsageSegment', TerminalUsageSegmentSchema);
  const Accounts = conn.model('BrokerAccount', BrokerAccountSchema);
  await Promise.all([Sessions.init(), Segments.init(), Accounts.init()]);

  // ── Lease locks ──────────────────────────────────────────────────────────
  const a = new LeaseLockService(conn);
  const b = new LeaseLockService(conn);
  await a.onModuleInit();

  await check('lease: first acquirer wins, second is refused', async () => {
    const leaseA = await a.tryAcquire('it:lock', 2_000);
    assert.ok(leaseA, 'A should acquire');
    assert.equal(leaseA.token, 1);
    assert.equal(await b.tryAcquire('it:lock', 2_000), null);
  });

  await check('lease: concurrent acquisition by 10 contenders yields exactly one holder', async () => {
    const contenders = Array.from({ length: 10 }, () => new LeaseLockService(conn));
    const got = await Promise.all(contenders.map((c) => c.tryAcquire('it:race', 5_000)));
    assert.equal(got.filter(Boolean).length, 1);
  });

  await check('lease: renew keeps it, takeover only after expiry, fencing token increases', async () => {
    const leaseA = await a.tryAcquire('it:lock', 1_500);
    assert.ok(await a.renew(leaseA, 1_500));
    await sleep(1_700);
    const leaseB = await b.tryAcquire('it:lock', 5_000);
    assert.ok(leaseB, 'B should take over the expired lease');
    assert.ok(leaseB.token > leaseA.token, `token ${leaseB.token} should exceed ${leaseA.token}`);
    assert.equal(await a.renew(leaseA, 1_500), false, 'stale holder must fail to renew');
    assert.equal(await a.isCurrent(leaseA), false);
    assert.equal(await b.isCurrent(leaseB), true);
    await b.release(leaseB);
    assert.ok(await a.tryAcquire('it:lock', 1_500), 'released lease is free again');
  });

  // ── Registry + manager with fake MRPC ────────────────────────────────────
  const registry = new TerminalRegistryService(Sessions, Segments);
  registerTerminalLifecycle(registry);
  const ownerId = new mongoose.Types.ObjectId();
  const account = await Accounts.create({
    ownerId,
    platform: 'MT5',
    brokerName: 'EC Markets',
    serverName: 'ECMarkets-Demo',
    accountLogin: '1001',
    password: { ciphertext: 'x', iv: 'x', authTag: 'x' },
    connectionStatus: 'CONNECTED',
    terminalId: 'T1',
    keepSession: true,
    enabled: true,
  });
  const accountId = String(account._id);

  let health = 'healthy';
  let connectBehaviour = 'ok';
  let connectCalls = 0;
  let terminalSeq = 1;
  const connections = {
    async checkConnect() {
      if (health === 'not_found') throw new MetaRpcTerminalNotFoundError();
      if (health === 'timeout') throw new Error('MetaRPC request failed or timed out.');
      return { isAlive: true, apiIsAlive: true, terminalIsConnectedToMtServer: true };
    },
  };
  const brokers = {
    async markSessionHealthy() {},
    async markSessionLost(id, reason) {
      const row = await Accounts.findById(id);
      const old = row.terminalId;
      row.terminalId = undefined;
      row.connectionStatus = 'DISCONNECTED';
      row.keepSession = false;
      row.lastConnectionError = reason;
      await row.save();
      if (old) registry.onReleased({ accountId: id, terminalId: old });
    },
    async connect(owner, id) {
      connectCalls += 1;
      if (connectBehaviour === 'auth') throw new Error('MetaRPC could not log in to the broker (invalid login).');
      if (connectBehaviour === 'flaky') throw new Error('MetaRPC request failed or timed out.');
      terminalSeq += 1;
      const tid = `T${terminalSeq}`;
      await Accounts.updateOne({ _id: id }, { $set: { terminalId: tid, connectionStatus: 'CONNECTED', keepSession: true } });
      await registry.recordConnected({
        accountId: id, ownerId: owner, terminalId: tid, platform: 'MT5',
        brokerName: 'EC Markets', serverName: 'ECMarkets-Demo', accountLogin: '1001',
      });
    },
  };
  const env = {
    TERMINAL_MANAGER_ENABLED: 'true',
    TERMINAL_AUTO_RECONNECT: 'true',
    TERMINAL_RECONNECT_BASE_MS: '1000',
    TERMINAL_RECONNECT_MAX_ATTEMPTS: '3',
    TERMINAL_MAX_TRANSIENT_FAILURES: '2',
  };
  const config = { get: (k) => env[k] };
  const roles = { has: () => true };
  const manager = new TerminalManagerService(config, roles, a, registry, brokers, connections, Sessions, Accounts);
  const settle = () => sleep(150); // let fire-and-forget registry writes land

  await check('manager: backfills a session for a pre-existing connected account and records a heartbeat', async () => {
    await manager.tick();
    await settle();
    const session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.ok(session, 'session created');
    assert.equal(session.connectionStatus, 'connected');
    assert.equal(session.desiredState, 'connected');
    assert.equal(session.mrpcTerminalId, 'T1');
    assert.ok(session.lastHeartbeatAt);
    assert.equal(await Segments.countDocuments({ brokerAccountId: account._id, open: true }), 1);
    assert.equal(manager.getState().isLeader, true);
  });

  await check('manager: a second process does not run the pass while the first holds leadership', async () => {
    const other = new TerminalManagerService(config, roles, b, registry, brokers, connections, Sessions, Accounts);
    await other.tick();
    assert.equal(other.getState().isLeader, false);
    assert.equal(other.getState().lastPass, undefined);
  });

  await check('manager: transient check failures keep the session, then show error', async () => {
    health = 'timeout';
    await manager.tick();
    let session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.equal(session.connectionStatus, 'connected');
    assert.equal(session.mrpcTerminalId, 'T1');
    await manager.tick();
    session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.equal(session.connectionStatus, 'error');
    assert.equal((await Accounts.findById(account._id)).terminalId, 'T1', 'terminal must not be dropped on timeouts');
  });

  await check('manager: lost terminal → released, segment closed, auto re-login opens a new terminal + segment', async () => {
    health = 'not_found';
    await manager.tick();
    await settle();
    health = 'healthy';
    const fresh = await Accounts.findById(account._id);
    assert.equal(fresh.terminalId, 'T2', `expected re-login to T2, got ${fresh.terminalId}`);
    assert.equal(connectCalls, 1);
    const session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.equal(session.connectionStatus, 'connected');
    assert.equal(session.reconnectAttempts, 0);
    const segments = await Segments.find({ brokerAccountId: account._id }).sort({ startedAt: 1 });
    assert.equal(segments.length, 2);
    assert.equal(segments[0].open, false);
    assert.equal(segments[0].mrpcTerminalId, 'T1');
    assert.equal(segments[1].open, true);
    assert.equal(segments[1].mrpcTerminalId, 'T2');
  });

  await check('manager: failed re-login backs off (no retry before nextReconnectAt)', async () => {
    connectBehaviour = 'flaky';
    health = 'not_found';
    const before = connectCalls;
    await manager.tick(); // releases T2 and attempts once
    await settle();
    health = 'healthy';
    assert.equal(connectCalls, before + 1);
    let session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.equal(session.connectionStatus, 'reconnecting');
    assert.equal(session.reconnectAttempts, 1);
    assert.ok(session.nextReconnectAt > new Date());
    await manager.tick(); // inside the backoff window → no attempt
    assert.equal(connectCalls, before + 1, 'must not retry inside the backoff window');
    await Sessions.updateOne({ _id: session._id }, { $set: { nextReconnectAt: new Date(Date.now() - 1) } });
    connectBehaviour = 'ok';
    await manager.tick();
    await settle();
    session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.equal(session.connectionStatus, 'connected');
    assert.equal(connectCalls, before + 2);
  });

  await check('manager: authentication failure is not retried', async () => {
    connectBehaviour = 'auth';
    health = 'not_found';
    const before = connectCalls;
    await manager.tick();
    await settle();
    health = 'healthy';
    let session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.equal(session.connectionStatus, 'error');
    await Sessions.updateOne({ _id: session._id }, { $set: { nextReconnectAt: new Date(Date.now() - 1) } });
    await manager.tick();
    assert.equal(connectCalls, before + 1, 'auth failure must not be retried');
  });

  await check('manager: customer disconnect stops auto re-login', async () => {
    connectBehaviour = 'ok';
    registry.onUserDisconnected({ accountId });
    await settle();
    const session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.equal(session.desiredState, 'disconnected');
    const before = connectCalls;
    await manager.tick();
    assert.equal(connectCalls, before, 'no re-login after the customer disconnected');
    assert.equal(await Segments.countDocuments({ brokerAccountId: account._id, open: true }), 0);
  });

  await check('registry: removed account stays disabled even if a user-disconnect write races it', async () => {
    registry.onRemoved({ accountId });
    registry.onUserDisconnected({ accountId });
    await sleep(300);
    const session = await Sessions.findOne({ brokerAccountId: account._id });
    assert.equal(session.connectionStatus, 'disabled');
  });

  await check('segments: unique open segment per account survives concurrent connects', async () => {
    const acc2 = new mongoose.Types.ObjectId();
    const event = {
      accountId: String(acc2), ownerId: String(ownerId), terminalId: 'TX', platform: 'MT5',
      brokerName: 'B', serverName: 'S', accountLogin: '2',
    };
    await Promise.all([registry.recordConnected(event), registry.recordConnected(event), registry.recordConnected(event)]);
    assert.equal(await Segments.countDocuments({ brokerAccountId: acc2, open: true }), 1);
  });

  await manager.onModuleDestroy();
  await conn.dropDatabase();
  await conn.close();

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
