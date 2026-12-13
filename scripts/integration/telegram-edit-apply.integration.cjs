/**
 * Integration check: Telegram signal edit → (opt-in) SL/TP change on open positions, against a REAL
 * MongoDB with the broker faked. Never touches MRPC, Telegram or a broker; never sends an order.
 *
 * Usage (from trade-ai-api/, after compiling to .di-check-dist):
 *   npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false
 *   INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_edits node scripts/integration/telegram-edit-apply.integration.cjs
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

const { TelegramSignalEditService } = req('telegram-group-signals/telegram-signal-edit.service.js');
const { TelegramSignalEditApplyService } = req('telegram-group-signals/telegram-signal-edit-apply.service.js');
const { TelegramIngestedSignalSchema } = req('telegram-group-signals/schemas/telegram-ingested-signal.schema.js');
const { TelegramSignalRevisionSchema } = req('telegram-group-signals/schemas/telegram-signal-revision.schema.js');
const { TelegramUserLinkSchema } = req('telegram-group-signals/schemas/telegram-user-link.schema.js');
const { parseTelegramGroupSignal } = req('telegram-group-signals/parse-telegram-group-signal.util.js');
const { telegramSignalPayloadForDb } = req('telegram-group-signals/telegram-signal-db.util.js');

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
  const Records = conn.model('TelegramIngestedSignal', TelegramIngestedSignalSchema);
  const Revisions = conn.model('TelegramSignalRevision', TelegramSignalRevisionSchema);
  const Links = conn.model('TelegramUserLink', TelegramUserLinkSchema);
  await Promise.all([Records.init(), Revisions.init()]);

  const flags = { TELEGRAM_EDIT_TRACKING: 'true', TELEGRAM_EDIT_APPLY: 'true' };
  const config = { get: (k) => flags[k] };
  const positions = new Map();
  const modifies = [];
  const brokers = {
    listOpenPositions: async () => ({ positions: [...positions.values()] }),
    symbolQuote: async () => ({ bid: 4005, ask: 4005.2 }),
    modifyOrder: async (ownerId, accountId, input) => {
      modifies.push({ ownerId, accountId, input });
      return { accountId, ticket: input.ticket, execution: { returnedCode: 10009 } };
    },
  };
  const pushes = [];
  const push = { notifyOwner: (ownerId, msg) => pushes.push({ ownerId, msg }) };
  const applier = new TelegramSignalEditApplyService(Links, Records, Revisions, brokers, config);
  const edits = new TelegramSignalEditService(Records, Revisions, push, config, applier);

  const ownerId = new mongoose.Types.ObjectId();
  const accountId = new mongoose.Types.ObjectId();
  const groupId = '-1009';
  let messageId = 100;

  async function seed({ smart = false, pending = false, positionSl = 3990, positionTp = 4030 } = {}) {
    messageId += 1;
    const text = '#XAUUSD BUY 4000\nTP1 4030\nSL 3990';
    const meta = { groupId, groupName: 'G', messageId, senderId: '1', messageTimestamp: 1, ingestKind: 'live' };
    const signal = parseTelegramGroupSignal({ ...meta, text });
    if ('rejected' in signal) throw new Error(`seed did not parse: ${signal.reason}`);
    const ticket = 5000 + messageId;
    await Records.create({
      ownerId, groupId, messageId, ingestKind: 'live', status: 'NOTIFIED',
      payload: telegramSignalPayloadForDb(signal), rawMessage: text,
      tradeExecutions: [{
        accountId, tradeTicket: ticket, tradePending: pending, entryPrice: 4000, currentStopLoss: 3990,
        trailStepsApplied: 0, ...(smart ? { smartStopLoss: 3995, smartTakeProfit: 4010, smartVolume: 0.01 } : {}),
      }],
    });
    positions.clear();
    positions.set(ticket, { accountId: String(accountId), ticket, symbol: 'XAUUSD', side: 'BUY', volume: 0.01,
      priceOpen: 4000, stopLoss: positionSl, takeProfit: positionTp });
    modifies.length = 0;
    pushes.length = 0;
    return { ticket, meta };
  }
  const edit = (meta, text, editDate = 1000) =>
    edits.recordEdit({ ownerId: String(ownerId), ...meta, editDate, text });

  await Links.collection.insertOne({ ownerId, applySignalEdits: false, sessionCiphertext: 'x', sessionIv: 'x', sessionAuthTag: 'x' });

  await check('customer not opted in: edit is recorded and notified, position untouched', async () => {
    const { meta } = await seed();
    assert.equal(await edit(meta, '#XAUUSD BUY 4000\nTP1 4030\nSL 3995'), 'signal_modified');
    assert.equal(modifies.length, 0);
    assert.match(pushes[0].msg.body, /NOT changed automatically/);
  });

  await check('opt-in endpoint logic: setCustomerOptIn persists and reports server flag', async () => {
    const out = await applier.setCustomerOptIn(String(ownerId), true);
    assert.deepEqual(out, { applySignalEdits: true, serverEnabled: true });
  });

  await check('tighter SL is applied once; TP kept as on broker; record currentStopLoss updated', async () => {
    const { ticket, meta } = await seed();
    await edit(meta, '#XAUUSD BUY 4000\nTP1 4030\nSL 3995');
    assert.equal(modifies.length, 1);
    assert.deepEqual(modifies[0].input, { ticket, stopLoss: 3995, takeProfit: 4030 });
    const rec = await Records.findOne({ messageId }).lean();
    assert.equal(rec.tradeExecutions[0].currentStopLoss, 3995);
    const rev = await Revisions.findOne({ messageId }).lean();
    assert.equal(rev.applyResults[0].status, 'applied');
    assert.match(pushes[0].msg.body, /Applied to 1 of 1/);
  });

  await check('the same edit delivered again is not applied twice', async () => {
    const before = modifies.length;
    const meta = { groupId, groupName: 'G', messageId, senderId: '1', messageTimestamp: 1, ingestKind: 'live' };
    assert.equal(await edit(meta, '#XAUUSD BUY 4000\nTP1 4030\nSL 3995'), undefined);
    assert.equal(modifies.length, before);
  });

  await check('a widened SL is never applied', async () => {
    const { meta } = await seed();
    await edit(meta, '#XAUUSD BUY 4000\nTP1 4030\nSL 3980');
    assert.equal(modifies.length, 0);
    const rev = await Revisions.findOne({ messageId }).lean();
    assert.equal(rev.applyResults[0].status, 'skipped');
    assert.match(rev.applyResults[0].reason, /widen/);
  });

  await check('a new final target moves the TP when the position still has the signal TP', async () => {
    const { ticket, meta } = await seed();
    await edit(meta, '#XAUUSD BUY 4000\nTP1 4040\nSL 3990');
    assert.deepEqual(modifies[0]?.input, { ticket, stopLoss: 3990, takeProfit: 4040 });
  });

  await check('TP changed since placement (e.g. profit protect) is left alone', async () => {
    const { meta } = await seed({ positionTp: 4020 });
    await edit(meta, '#XAUUSD BUY 4000\nTP1 4040\nSL 3990');
    assert.equal(modifies.length, 0);
  });

  await check('entry or side edits never touch positions', async () => {
    const { meta } = await seed();
    await edit(meta, '#XAUUSD BUY 4002\nTP1 4030\nSL 3995');
    assert.equal(modifies.length, 0);
  });

  await check('Smart Order rows and pending orders are skipped', async () => {
    let s = await seed({ smart: true });
    await edit(s.meta, '#XAUUSD BUY 4000\nTP1 4030\nSL 3995');
    assert.equal(modifies.length, 0);
    s = await seed({ pending: true });
    await edit(s.meta, '#XAUUSD BUY 4000\nTP1 4030\nSL 3995');
    assert.equal(modifies.length, 0);
    const rev = await Revisions.findOne({ messageId }).lean();
    assert.match(rev.applyResults[0].reason, /Pending/);
  });

  await check('server flag off: nothing applied even when the customer opted in', async () => {
    flags.TELEGRAM_EDIT_APPLY = 'false';
    const { meta } = await seed();
    await edit(meta, '#XAUUSD BUY 4000\nTP1 4030\nSL 3995');
    assert.equal(modifies.length, 0);
    flags.TELEGRAM_EDIT_APPLY = 'true';
  });

  await check('a broker error is recorded as failed and does not break edit recording', async () => {
    const { meta } = await seed();
    const orig = brokers.modifyOrder;
    brokers.modifyOrder = async () => { throw new Error('The broker rejected the modify (INVALID_STOPS).'); };
    assert.equal(await edit(meta, '#XAUUSD BUY 4000\nTP1 4030\nSL 3995'), 'signal_modified');
    brokers.modifyOrder = orig;
    const rev = await Revisions.findOne({ messageId }).lean();
    assert.equal(rev.applyResults[0].status, 'failed');
    assert.match(rev.applyResults[0].reason, /INVALID_STOPS/);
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
