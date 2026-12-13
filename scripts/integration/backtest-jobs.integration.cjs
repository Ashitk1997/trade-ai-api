/**
 * Integration check for asynchronous backtest jobs against a REAL MongoDB, with the backtest engine faked.
 * Never touches MRPC or a broker.
 *
 *   npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false
 *   INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_backtests node scripts/integration/backtest-jobs.integration.cjs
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
const { BacktestJobsService } = req('modules/backtests/backtest-jobs.service.js');
const { BacktestJobSchema } = req('modules/backtests/backtest-job.schema.js');

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error && (error.stack || error.message)]);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
  await conn.dropDatabase();
  const Jobs = conn.model('BacktestJob', BacktestJobSchema);
  await Jobs.init();

  const flags = { BACKTEST_JOBS_ENABLED: 'true', BACKTEST_JOB_TIMEOUT_MS: '2000' };
  const config = { get: (k) => flags[k] };
  const calls = [];
  let behaviour = async () => ({ summary: { trades: 2, netPnl: 12.5 }, trades: [{ a: 1 }, { a: 2 }], historyProvider: 'MT5', timeframe: 5 });
  const strategies = { backtestReport: async (ownerId, input) => { calls.push({ ownerId, input }); return behaviour(input); } };
  const a = new BacktestJobsService(Jobs, strategies, config);
  const b = new BacktestJobsService(Jobs, strategies, config);
  const owner = new mongoose.Types.ObjectId().toString();
  const other = new mongoose.Types.ObjectId().toString();
  const input = { symbol: 'XAUUSD', strategyId: 'EMA_CROSS', fromDate: '2026-11-01', toDate: '2026-11-07', spread: 0.2, exitMode: 'ALL' };
  const waitFor = async (id, statuses) => {
    for (let i = 0; i < 100; i += 1) {
      const j = await Jobs.findById(id).lean();
      if (statuses.includes(j.status)) return j;
      await sleep(30);
    }
    throw new Error(`job ${id} did not reach ${statuses}`);
  };

  await check('disabled server refuses to queue (503)', async () => {
    flags.BACKTEST_JOBS_ENABLED = 'false';
    await assert.rejects(a.submit(owner, input), (e) => e.getStatus() === 503);
    flags.BACKTEST_JOBS_ENABLED = 'true';
  });

  await check('submit → worker runs it → succeeded with report, summary and provenance', async () => {
    const job = await a.submit(owner, input);
    assert.equal(job.status, 'queued');
    await a.pump();
    const done = await waitFor(job.id, ['succeeded', 'failed']);
    assert.equal(done.status, 'succeeded', done.error);
    assert.equal(done.summary.trades, 2);
    assert.equal(done.result.trades.length, 2);
    assert.equal(done.provenance.historyProvider, 'MT5');
    assert.equal(done.provenance.symbol, 'XAUUSD');
    assert.equal(done.provenance.spread, 0.2);
    assert.equal(calls.at(-1).ownerId, owner);
    const view = await a.get(owner, job.id);
    assert.equal(view.result.trades.length, 2);
    const listed = await a.list(owner, 1, 10, 0);
    assert.equal(listed.items[0].result, undefined, 'list must not carry the full report');
  });

  await check('another customer cannot read or cancel the job (404)', async () => {
    const job = (await a.list(owner, 1, 1, 0)).items[0];
    await assert.rejects(a.get(other, job.id), (e) => e.getStatus() === 404);
    await assert.rejects(a.cancel(other, job.id), (e) => e.getStatus() === 404);
  });

  await check('two workers claiming at once never take the same job', async () => {
    await Jobs.deleteMany({});
    for (let i = 0; i < 3; i += 1) await Jobs.create({ ownerId: owner, input, status: 'queued' });
    const claims = await Promise.all([a.claimNext(), b.claimNext(), a.claimNext(), b.claimNext(), a.claimNext()]);
    const ids = claims.filter(Boolean).map((j) => String(j._id));
    assert.equal(ids.length, 3);
    assert.equal(new Set(ids).size, 3);
  });

  await check('engine error and timeout end as failed with a message', async () => {
    await Jobs.deleteMany({});
    behaviour = async () => { throw new Error('The date range is invalid.'); };
    const bad = await a.submit(owner, input);
    await a.pump();
    assert.match((await waitFor(bad.id, ['failed'])).error, /date range/);
    behaviour = () => new Promise(() => undefined);
    const slow = await a.submit(owner, input);
    await a.pump();
    const failed = await (async () => { for (let i = 0; i < 150; i += 1) { const j = await Jobs.findById(slow.id).lean(); if (j.status === 'failed') return j; await sleep(30); } return Jobs.findById(slow.id).lean(); })();
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /longer than/);
  });

  await check('per-customer limit: a 4th active job is refused (409)', async () => {
    await Jobs.deleteMany({});
    for (let i = 0; i < 3; i += 1) await a.submit(owner, input);
    await assert.rejects(a.submit(owner, input), (e) => e.getStatus() === 409);
    assert.equal((await a.submit(other, input)).status, 'queued');
  });

  await check('cancel works only while queued', async () => {
    await Jobs.deleteMany({});
    const q = await a.submit(owner, input);
    assert.equal((await a.cancel(owner, q.id)).status, 'cancelled');
    const r = await Jobs.create({ ownerId: owner, input, status: 'running', heartbeatAt: new Date(), attempts: 1 });
    await assert.rejects(a.cancel(owner, String(r._id)), (e) => e.getStatus() === 409);
  });

  await check('dead worker: stale running job is requeued once, then failed', async () => {
    await Jobs.deleteMany({});
    const old = new Date(Date.now() - 20 * 60_000);
    const first = await Jobs.create({ ownerId: owner, input, status: 'running', heartbeatAt: old, attempts: 1, workerId: 'dead' });
    const second = await Jobs.create({ ownerId: owner, input, status: 'running', heartbeatAt: old, attempts: 2, workerId: 'dead' });
    const fresh = await Jobs.create({ ownerId: owner, input, status: 'running', heartbeatAt: new Date(), attempts: 1, workerId: 'alive' });
    assert.equal(await a.recoverStale(), 2);
    assert.equal((await Jobs.findById(first._id).lean()).status, 'queued');
    assert.equal((await Jobs.findById(second._id).lean()).status, 'failed');
    assert.equal((await Jobs.findById(fresh._id).lean()).status, 'running');
  });

  await check('a late result from a worker that lost the job is discarded', async () => {
    await Jobs.deleteMany({});
    behaviour = async () => { await sleep(150); return { summary: { trades: 9 } }; };
    const job = await a.submit(owner, input);
    const claimed = await a.claimNext();
    const run = a.run(claimed);
    await sleep(30);
    await Jobs.updateOne({ _id: job.id }, { $set: { status: 'queued' }, $unset: { workerId: 1 } });
    await run;
    const after = await Jobs.findById(job.id).lean();
    assert.equal(after.status, 'queued');
    assert.equal(after.summary, undefined);
  });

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
