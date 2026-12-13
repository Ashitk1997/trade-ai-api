/**
 * Integration check for Telegram order intents against a REAL MongoDB, with the broker faked.
 * Never touches MRPC, Telegram or a broker, and never sends an order.
 *
 * Usage (from trade-ai-api/, after compiling to .di-check-dist):
 *   npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false
 *   INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_intents node scripts/integration/telegram-order-intents.integration.cjs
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
const { TelegramOrderIntentService } = req('telegram-group-signals/telegram-order-intent.service.js');
const { TelegramOrderIntentSchema } = req('telegram-group-signals/schemas/telegram-order-intent.schema.js');

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error && error.message]);
  }
}

async function main() {
  const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
  await conn.dropDatabase();
  const Intents = conn.model('TelegramOrderIntent', TelegramOrderIntentSchema);
  await Intents.init();

  const lookups = [];
  let nextLookup = () => ({ status: 'not_found' });
  const brokers = {
    lookupOrderByComment: async (ownerId, accountId, criteria) => {
      lookups.push({ ownerId, accountId, criteria });
      return nextLookup(criteria);
    },
  };
  const pushes = [];
  const push = { notifyOwner: (ownerId, msg) => pushes.push({ ownerId, msg }) };
  const config = { get: (k) => (k === 'TELEGRAM_ORDER_INTENTS' ? 'true' : undefined) };
  const locksA = new LeaseLockService(conn);
  const locksB = new LeaseLockService(conn);
  await locksA.onModuleInit();
  const svcA = new TelegramOrderIntentService(Intents, brokers, push, config, undefined, locksA);
  const svcB = new TelegramOrderIntentService(Intents, brokers, push, config, undefined, locksB);

  const ownerId = new mongoose.Types.ObjectId().toString();
  const accountId = new mongoose.Types.ObjectId().toString();
  const base = {
    ownerId, accountId, groupId: '-1001', messageId: 42, leg: 'signal', occurrence: 1,
    comment: 'TG-42', symbol: 'XAUUSDm', side: 'BUY', volume: 0.01, orderType: 'Buy',
  };

  await check('begin: 10 concurrent attempts for one target → exactly one started, nine duplicates', async () => {
    const out = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? svcA : svcB).begin(base)));
    assert.equal(out.filter((r) => r.status === 'started').length, 1);
    assert.equal(out.filter((r) => r.status === 'duplicate').length, 9);
    assert.equal(await Intents.countDocuments({}), 1);
  });

  await check('begin: a different leg or occurrence on the same signal is its own intent', async () => {
    assert.equal((await svcA.begin({ ...base, leg: 'smart' })).status, 'started');
    assert.equal((await svcA.begin({ ...base, occurrence: 2 })).status, 'started');
  });

  await check('settle: placed records the ticket; a later settle cannot overwrite it', async () => {
    const r = await svcA.begin({ ...base, messageId: 43, comment: 'TG-43' });
    await svcA.settle(r.id, { state: 'placed', ticket: 1001, pending: false });
    await svcA.settle(r.id, { state: 'failed', error: 'late' });
    const doc = await Intents.findById(r.id).lean();
    assert.equal(doc.state, 'placed');
    assert.equal(doc.ticket, 1001);
  });

  // Age intents by rewriting createdAt (timestamps are set by Mongoose on insert).
  async function makeAged(overrides, ageMs) {
    const r = await svcA.begin({ ...base, ...overrides });
    await Intents.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(r.id) },
      { $set: { createdAt: new Date(Date.now() - ageMs) } },
    );
    return r.id;
  }

  await check('reconcile: a fresh sending intent (< 2 min) is left alone', async () => {
    await Intents.deleteMany({});
    lookups.length = 0;
    await makeAged({ messageId: 50, comment: 'TG-50' }, 30_000);
    assert.equal(await svcA.reconcileOnce(), 0);
    assert.equal(lookups.length, 0);
  });

  await check('reconcile: crash-stuck intent is recovered from broker state, sibling tickets excluded, owner notified', async () => {
    await Intents.deleteMany({});
    lookups.length = 0;
    pushes.length = 0;
    const sib = await svcA.begin({ ...base, messageId: 60, comment: 'TG-60', leg: 'smart' });
    await svcA.settle(sib.id, { state: 'placed', ticket: 7000, pending: false });
    const id = await makeAged({ messageId: 60, comment: 'TG-60' }, 3 * 60_000);
    nextLookup = () => ({ status: 'found', ticket: 7001, pending: false });
    assert.equal(await svcA.reconcileOnce(), 1);
    const doc = await Intents.findById(id).lean();
    assert.equal(doc.state, 'recovered');
    assert.equal(doc.ticket, 7001);
    assert.deepEqual(lookups[0].criteria.excludeTickets, [7000]);
    assert.equal(lookups[0].criteria.symbol, 'XAUUSDm');
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].ownerId, ownerId);
  });

  await check('reconcile: not found keeps waiting before 10 min, becomes not_found after', async () => {
    await Intents.deleteMany({});
    nextLookup = () => ({ status: 'not_found' });
    const young = await makeAged({ messageId: 70, comment: 'TG-70' }, 5 * 60_000);
    const old = await makeAged({ messageId: 71, comment: 'TG-71' }, 11 * 60_000);
    assert.equal(await svcA.reconcileOnce(), 1);
    const y = await Intents.findById(young).lean();
    const o = await Intents.findById(old).lean();
    assert.equal(y.state, 'sending');
    assert.equal(y.reconcileAttempts, 1);
    assert.equal(o.state, 'not_found');
  });

  await check('reconcile: unreadable broker waits, then becomes unresolved after 24 h', async () => {
    await Intents.deleteMany({});
    nextLookup = () => ({ status: 'unavailable', reason: 'Account is not connected.' });
    const id = await makeAged({ messageId: 80, comment: 'TG-80' }, 25 * 60 * 60_000);
    const young = await makeAged({ messageId: 81, comment: 'TG-81' }, 60 * 60_000);
    assert.equal(await svcA.reconcileOnce(), 1);
    assert.equal((await Intents.findById(id).lean()).state, 'unresolved');
    assert.equal((await Intents.findById(young).lean()).state, 'sending');
  });

  await check('reconcile: only the lease holder works (second instance does nothing)', async () => {
    await Intents.deleteMany({});
    lookups.length = 0;
    nextLookup = () => ({ status: 'found', ticket: 9001, pending: true });
    await makeAged({ messageId: 90, comment: 'TG-90' }, 3 * 60_000);
    // svcA already holds the lease from earlier passes.
    assert.equal(await svcB.reconcileOnce(), 0);
    assert.equal(lookups.length, 0);
    assert.equal(await svcA.reconcileOnce(), 1);
  });

  await check('reconcile: a settle that lands during the lookup wins; reconciler does not overwrite', async () => {
    await Intents.deleteMany({});
    const id = await makeAged({ messageId: 95, comment: 'TG-95' }, 3 * 60_000);
    nextLookup = async () => {
      await svcA.settle(id, { state: 'placed', ticket: 9500, pending: false });
      return { status: 'found', ticket: 9999, pending: false };
    };
    assert.equal(await svcA.reconcileOnce(), 0);
    const doc = await Intents.findById(id).lean();
    assert.equal(doc.state, 'placed');
    assert.equal(doc.ticket, 9500);
  });

  await check('reconcile: resolved intents are never looked up again', async () => {
    lookups.length = 0;
    nextLookup = () => ({ status: 'found', ticket: 1, pending: false });
    await svcA.reconcileOnce();
    assert.equal(lookups.length, 0);
  });

  await conn.dropDatabase();
  await conn.close();
}

main()
  .catch((error) => {
    results.push(['FAIL', 'harness', error && error.stack]);
  })
  .finally(() => {
    for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      ${detail}` : ''}`);
    const failed = results.filter((r) => r[0] === 'FAIL').length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
