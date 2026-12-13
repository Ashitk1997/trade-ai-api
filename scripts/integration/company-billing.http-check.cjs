/**
 * HTTP check of the /api/v1 billing + terminal routes against a running API that uses a THROWAWAY
 * database. Seeds users/segments directly into that database, signs JWTs with the API's JWT_SECRET.
 *
 *   INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_di_check API_URL=http://127.0.0.1:4999 \
 *   node scripts/integration/company-billing.http-check.cjs
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const uri = process.env.INTEGRATION_MONGODB_URI;
const api = process.env.API_URL || 'http://127.0.0.1:4999';
if (!uri || !/\/(tradeai_it|tradeai_di_check)[^/]*$/.test(uri)) {
  console.error('INTEGRATION_MONGODB_URI must name a throwaway tradeai_it*/tradeai_di_check database.');
  process.exit(2);
}
function jwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const line = fs.readFileSync('.env', 'utf8').split(/\r?\n/).find((l) => l.startsWith('JWT_SECRET='));
  return line.slice('JWT_SECRET='.length).trim().replace(/^["']|["']$/g, '');
}

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, e.message]); }
}
async function call(method, path, token, body) {
  const res = await fetch(api + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json };
}

async function main() {
  const conn = await mongoose.createConnection(uri).asPromise();
  const db = conn.db;
  for (const c of ['users', 'terminalSessions', 'terminalUsageSegments', 'mrpcRecharges', 'billingLedger', 'usageReconciliations', 'companyWallets']) {
    await db.collection(c).deleteMany({});
  }
  const ids = { superAdmin: new mongoose.Types.ObjectId(), admin: new mongoose.Types.ObjectId(), cust1: new mongoose.Types.ObjectId(), cust2: new mongoose.Types.ObjectId() };
  await db.collection('users').insertMany([
    { _id: ids.superAdmin, email: 'sa@test.local', passwordHash: 'x', role: 'super_admin' },
    { _id: ids.admin, email: 'admin@test.local', passwordHash: 'x', role: 'admin' },
    { _id: ids.cust1, email: 'c1@test.local', passwordHash: 'x', role: 'user' },
    { _id: ids.cust2, email: 'c2@test.local', passwordHash: 'x', role: 'user' },
  ]);
  const acc1 = new mongoose.Types.ObjectId();
  const acc2 = new mongoose.Types.ObjectId();
  await db.collection('terminalSessions').insertMany([
    { brokerAccountId: acc1, customerId: ids.cust1, platform: 'MT5', brokerName: 'EC Markets', accountLogin: '1', connectionStatus: 'connected', desiredState: 'connected', reconnectAttempts: 0, consecutiveCheckFailures: 0, updatedAt: new Date() },
    { brokerAccountId: acc2, customerId: ids.cust2, platform: 'MT5', brokerName: 'Other', accountLogin: '2', connectionStatus: 'error', desiredState: 'connected', reconnectAttempts: 2, consecutiveCheckFailures: 0, updatedAt: new Date() },
  ]);
  // November 2026: acc1 100 h, acc2 50 h (closed segments).
  const nov = (d, h) => new Date(Date.UTC(2026, 10, d, h));
  await db.collection('terminalUsageSegments').insertMany([
    { brokerAccountId: acc1, customerId: ids.cust1, mrpcTerminalId: 'A', platform: 'MT5', startedAt: nov(1, 0), lastSeenAt: nov(5, 4), endedAt: nov(5, 4), open: false },
    { brokerAccountId: acc2, customerId: ids.cust2, mrpcTerminalId: 'B', platform: 'MT5', startedAt: nov(10, 0), lastSeenAt: nov(12, 2), endedAt: nov(12, 2), open: false },
  ]);

  const secret = jwtSecret();
  const tok = (id, role, email) => jwt.sign({ sub: String(id), email, role }, secret, { expiresIn: 600 });
  const sa = tok(ids.superAdmin, 'super_admin', 'sa@test.local');
  const admin = tok(ids.admin, 'admin', 'admin@test.local');
  const c1 = tok(ids.cust1, 'user', 'c1@test.local');

  await check('customer cannot read the company wallet (403)', async () => {
    assert.equal((await call('GET', '/api/v1/billing/company-wallet', c1)).status, 403);
  });
  await check('admin (not super admin) cannot record a recharge (403)', async () => {
    assert.equal((await call('POST', '/api/v1/billing/company-wallet/recharges', admin, { amount: 10, paidAt: '2026-11-01T00:00:00Z' })).status, 403);
  });
  await check('super admin configures the wallet', async () => {
    const r = await call('PATCH', '/api/v1/billing/company-wallet', sa, { ratePerTerminalHour: 0.05, lowBalanceThreshold: 20, currency: 'usd' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.currency, 'USD');
    assert.equal(r.json.autoRechargeAvailable, false);
  });
  await check('DTO validation rejects bad input (400)', async () => {
    assert.equal((await call('POST', '/api/v1/billing/company-wallet/recharges', sa, { amount: -5, paidAt: 'nope' })).status, 400);
    assert.equal((await call('POST', '/api/v1/billing/mrpc-usage/reconciliations', sa, { month: '2026-13', providerReportedCost: 1 })).status, 400);
  });
  await check('recharge recorded once; duplicate reference → 409', async () => {
    const body = { amount: 100, paidAt: '2026-11-01T00:00:00Z', reference: 'INV-1' };
    assert.equal((await call('POST', '/api/v1/billing/company-wallet/recharges', sa, body)).status, 201);
    assert.equal((await call('POST', '/api/v1/billing/company-wallet/recharges', sa, body)).status, 409);
  });
  await check('November usage: 150 h total, per-customer grouping, cost = hours × rate', async () => {
    const r = await call('GET', '/api/v1/billing/mrpc-usage?month=2026-11&groupBy=customer', admin);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.totalConnectedHours, 150);
    assert.equal(r.json.totalEstimatedCost, 7.5);
    assert.deepEqual(r.json.rows.map((x) => [x.customerEmail, x.connectedHours]), [['c1@test.local', 100], ['c2@test.local', 50]]);
  });
  await check('reconcile November against provider figure; second attempt → 409; future month refused', async () => {
    const r = await call('POST', '/api/v1/billing/mrpc-usage/reconciliations', sa, { month: '2026-11', providerReportedCost: 8 });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.estimatedCost, 7.5);
    assert.equal(r.json.variance, 0.5);
    assert.equal(r.json.withinTolerance, false);
    assert.equal((await call('POST', '/api/v1/billing/mrpc-usage/reconciliations', sa, { month: '2026-11', providerReportedCost: 8 })).status, 409);
    assert.equal((await call('POST', '/api/v1/billing/mrpc-usage/reconciliations', sa, { month: '2026-12', providerReportedCost: 1 })).status, 409);
  });
  await check('concurrent reconciliations of one month → exactly one succeeds and one ledger debit', async () => {
    const body = { month: '2026-10', providerReportedCost: 3 };
    const statuses = (await Promise.all([1, 2, 3, 4].map(() => call('POST', '/api/v1/billing/mrpc-usage/reconciliations', sa, body))))
      .map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409, 409, 409]);
    assert.equal(await db.collection('billingLedger').countDocuments({ type: 'provider_charge', month: '2026-10' }), 1);
    // Remove so the ledger totals below stay about November.
    await db.collection('billingLedger').deleteMany({ month: '2026-10' });
    await db.collection('usageReconciliations').deleteMany({ month: '2026-10' });
  });

  await check('ledger shows the recharge credit and provider charge debit', async () => {
    const r = await call('GET', '/api/v1/billing/ledger', admin);
    assert.equal(r.status, 200);
    assert.equal(r.json.total, 2);
    assert.equal(r.json.totals.recharge, 100);
    assert.equal(r.json.totals.provider_charge, -8);
    assert.equal(r.json.totals.net, 92);
  });
  await check('wallet estimate uses provider snapshot + later recharges − usage', async () => {
    await call('POST', '/api/v1/billing/company-wallet/provider-balance', sa, { balance: 50, asOf: '2026-11-08T00:00:00Z' });
    const r = await call('GET', '/api/v1/billing/company-wallet', admin);
    assert.equal(r.status, 200);
    // After 2026-11-08: no recharges; usage = acc2 50 h × 0.05 = 2.5 → 47.5
    assert.equal(r.json.estimate.basis, 'provider_snapshot');
    assert.equal(r.json.estimate.estimatedBalance, 47.5);
    assert.equal(r.json.estimate.lowBalance, false);
  });
  await check('customer sees only their own terminals', async () => {
    const r = await call('GET', '/api/v1/terminals', c1);
    assert.equal(r.status, 200);
    assert.equal(r.json.total, 1);
    assert.equal(r.json.items[0].customerId, String(ids.cust1));
    const s = await call('GET', '/api/v1/terminals/status', c1);
    assert.equal(s.json.total, 1);
    assert.equal(s.json.manager.isLeader, undefined, 'customers must not see process internals');
  });
  await check('customer cannot use admin terminal routes (403); admin sees all and can filter', async () => {
    assert.equal((await call('GET', '/api/v1/admin/terminals', c1)).status, 403);
    const all = await call('GET', '/api/v1/admin/terminals', admin);
    assert.equal(all.json.total, 2);
    const errors = await call('GET', '/api/v1/admin/terminals?status=error', admin);
    assert.equal(errors.json.total, 1);
    assert.equal((await call('GET', '/api/v1/admin/terminals?status=bogus', admin)).status, 400);
  });
  await check('audit log records super-admin money actions', async () => {
    const n = await db.collection('admin_audit_logs').countDocuments({ action: /^company_/ });
    assert.ok(n >= 4, `expected ≥4 audit rows, got ${n}`);
  });

  // ── Signals (Increment 3): order intents and edit settings ─────────────
  await db.collection('telegramOrderIntents').deleteMany({});
  await db.collection('telegram_user_links').deleteMany({ ownerId: { $in: [ids.cust1, ids.cust2] } });
  await db.collection('telegramOrderIntents').insertMany([
    { intentKey: 'it:1', ownerId: ids.cust1, accountId: acc1, groupId: '-1', messageId: 1, leg: 'signal', comment: 'TG-1', symbol: 'XAUUSD', side: 'BUY', volume: 0.01, state: 'placed', ticket: 11, reconcileAttempts: 0, createdAt: new Date() },
    { intentKey: 'it:2', ownerId: ids.cust2, accountId: acc2, groupId: '-1', messageId: 2, leg: 'signal', comment: 'TG-2', symbol: 'XAUUSD', side: 'SELL', volume: 0.01, state: 'unknown', reconcileAttempts: 0, createdAt: new Date() },
  ]);
  await check('customer sees only their own order intents', async () => {
    const r = await call('GET', '/api/v1/signals/order-intents', c1);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.total, 1);
    assert.equal(r.json.items[0].ticket, 11);
    assert.equal((await call('GET', '/api/v1/signals/order-intents')).status, 401);
  });
  await check('edit settings: default off, validated, persisted per customer', async () => {
    const linksName = 'telegram_user_links';
    await db.collection(linksName).insertOne({ ownerId: ids.cust1, sessionCiphertext: 'x', sessionIv: 'x', sessionAuthTag: 'x' });
    const before = await call('GET', '/api/v1/signals/edit-settings', c1);
    assert.equal(before.status, 200);
    assert.equal(before.json.applySignalEdits, false);
    assert.equal((await call('PUT', '/api/v1/signals/edit-settings', c1, { applySignalEdits: 'yes' })).status, 400);
    const put = await call('PUT', '/api/v1/signals/edit-settings', c1, { applySignalEdits: true });
    assert.equal(put.status, 200, JSON.stringify(put.json));
    assert.equal(put.json.applySignalEdits, true);
    const other = await call('GET', '/api/v1/signals/edit-settings', tok(ids.cust2, 'user', 'c2@test.local'));
    assert.equal(other.json.applySignalEdits, false);
    await db.collection(linksName).deleteMany({ ownerId: ids.cust1 });
  });

  // ── Trading audit log (Increment 4) ──────────────────────────────────
  await db.collection('tradingAuditLogs').deleteMany({});
  const c2 = tok(ids.cust2, 'user', 'c2@test.local');
  await check('trading audit: failed order and settings change are recorded with outcome; reads are not', async () => {
    const missing = new mongoose.Types.ObjectId();
    const order = await call('POST', `/brokers/accounts/${missing}/orders`, c1, { symbol: 'XAUUSD', side: 'BUY', volume: 0.01, orderType: 'Buy' });
    assert.ok(order.status >= 400, `expected an error, got ${order.status}`);
    await call('GET', '/brokers/accounts', c1);
    await call('PUT', '/api/v1/signals/edit-settings', c2, { applySignalEdits: false });
    await new Promise((r) => setTimeout(r, 300));
    const mine = await call('GET', '/api/v1/audit/trading', c1);
    assert.equal(mine.status, 200, JSON.stringify(mine.json));
    assert.equal(mine.json.total, 1, JSON.stringify(mine.json.items));
    const row = mine.json.items[0];
    assert.equal(row.action, 'POST /brokers/accounts/:accountId/orders');
    assert.equal(row.accountId, String(missing));
    assert.equal(row.outcome, 'error');
    assert.equal(row.statusCode, order.status);
    assert.equal(row.body.symbol, 'XAUUSD');
  });
  await check('trading audit: Telegram login secrets are redacted', async () => {
    await call('POST', '/telegram-group-signals/connect/phone', c1, { phoneNumber: '+919876543210' });
    await call('POST', '/telegram-group-signals/connect/code', c1, { code: '24680' });
    await new Promise((r) => setTimeout(r, 300));
    const raw = JSON.stringify(await db.collection('tradingAuditLogs').find({ action: /connect/ }).toArray());
    assert.ok(raw.length > 2, 'expected connect rows');
    assert.doesNotMatch(raw, /9876543210|24680/);
    assert.match(raw, /\[redacted\]/);
  });
  await check('trading audit: customers see only their own rows; admin sees all and filters', async () => {
    const other = await call('GET', '/api/v1/audit/trading', c2);
    assert.ok(other.json.items.every((r) => r.actorId === String(ids.cust2)));
    assert.equal((await call('GET', '/api/v1/admin/audit/trading', c1)).status, 403);
    const all = await call('GET', '/api/v1/admin/audit/trading', admin);
    assert.ok(all.json.total >= 4, `admin total ${all.json.total}`);
    const filtered = await call('GET', `/api/v1/admin/audit/trading?customerId=${ids.cust2}&outcome=success`, admin);
    assert.equal(filtered.json.total, 1);
    assert.equal((await call('GET', '/api/v1/admin/audit/trading?outcome=maybe', admin)).status, 400);
  });

  // ── Owner console + plan-based access; the API must run with PLAN_FEATURE_ACCESS=true ──
  await check('owner API: super admin only; overview, customers, detail', async () => {
    assert.equal((await call('GET', '/api/v1/admin/owner/overview', c1)).status, 403);
    assert.equal((await call('GET', '/api/v1/admin/owner/overview', admin)).status, 403);
    const o = await call('GET', '/api/v1/admin/owner/overview', sa);
    assert.equal(o.status, 200, JSON.stringify(o.json));
    for (const k of ['customers', 'revenue', 'live', 'attention', 'server']) assert.ok(k in o.json, k);
    assert.equal(o.json.attention.terminalsInError, 1);
    const list = await call('GET', '/api/v1/admin/owner/customers?search=c1@', sa);
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.items.map((u) => u.email), ['c1@test.local']);
    assert.equal((await call('GET', '/api/v1/admin/owner/customers/not-an-id', sa)).status, 400);
    const d = await call('GET', `/api/v1/admin/owner/customers/${ids.cust1}`, sa);
    assert.equal(d.status, 200, JSON.stringify(d.json));
    assert.equal(d.json.customer.email, 'c1@test.local');
    assert.equal(d.json.terminals.length, 1);
  });

  await check('owner plans: list with features; create validates; edit price/visibility', async () => {
    const p = await call('GET', '/api/v1/admin/owner/plans', sa);
    assert.equal(p.status, 200);
    assert.ok(p.json.plans.some((x) => x.id === 'telegram' && x.active === false));
    assert.ok(p.json.features.some((f) => f.key === 'telegram_auto_trade'));
    assert.equal(p.json.featureAccessEnforced, true);
    assert.equal((await call('POST', '/api/v1/admin/owner/plans', sa, { planId: 'gold_x', kind: 'plan' })).status, 400, 'name required');
    assert.equal((await call('POST', '/api/v1/admin/owner/plans', sa, { planId: 'gold_x', kind: 'plan', name: 'Gold', featureAccess: ['nope'] })).status, 400);
    const created = await call('POST', '/api/v1/admin/owner/plans', sa, { planId: `http_plan_${Date.now() % 100000}`, kind: 'plan', name: 'HTTP Plan', priceMonthlyUsd: 10, featureAccess: ['auto_trade'] });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.active, false);
    const upd = await call('PATCH', '/api/v1/admin/owner/plans/telegram_addon', sa, { priceMonthlyUsd: 15, active: true });
    assert.equal(upd.status, 200, JSON.stringify(upd.json));
    const addons = await call('GET', '/billing/addons', c1);
    assert.ok(addons.json.some((a) => a.id === 'telegram_addon' && a.priceMonthlyUsd === 15));
  });

  await check('plan access: Telegram auto-trade needs the add-on; turning off always works; owner grant unlocks', async () => {
    const sub = await call('GET', '/billing/subscription', c1);
    assert.equal(sub.status, 200);
    assert.equal(sub.json.featureAccessEnforced, true);
    assert.ok(sub.json.features.includes('telegram_auto_trade'), 'trial day includes Telegram auto-trade');
    assert.equal((await call('DELETE', `/api/v1/admin/owner/customers/${ids.cust1}/addons/telegram_addon`, sa)).status, 200);
    const blocked = await call('PATCH', '/telegram-group-signals/settings/auto-trade', c1, { enabled: true });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, 'PLAN_FEATURE_REQUIRED');
    assert.notEqual((await call('PATCH', '/telegram-group-signals/settings/auto-trade', c1, { enabled: false })).status, 403);
    assert.equal((await call('PUT', '/fusion-agent/settings', c1, { mt5AutoTradeEnabled: true })).status, 403);
    assert.notEqual((await call('PUT', '/fusion-agent/settings', c1, { mt5AutoTradeEnabled: false })).status, 403);
    assert.equal((await call('POST', `/api/v1/admin/owner/customers/${ids.cust1}/addons`, sa, { planId: 'telegram_addon', days: 3 })).status, 201);
    assert.notEqual((await call('PATCH', '/telegram-group-signals/settings/auto-trade', c1, { enabled: true })).status, 403);
    const ext = await call('PATCH', `/api/v1/admin/owner/customers/${ids.cust1}/subscription`, sa, { extendDays: 2, mt5AccountLimit: 3, note: 'goodwill' });
    assert.equal(ext.status, 200, JSON.stringify(ext.json));
    assert.equal(ext.json.limits.mt5Accounts, 3);
    assert.equal((await call('PATCH', `/api/v1/admin/owner/customers/${ids.cust1}/subscription`, sa, { extendDays: 2, currentPeriodEnd: '2027-01-01' })).status, 400);
    const n = await db.collection('admin_audit_logs').countDocuments({ action: { $in: ['owner.addon.grant', 'owner.addon.revoke', 'owner.subscription.update', 'owner.plan.update', 'owner.plan.create'] } });
    assert.ok(n >= 5, `owner actions audited, got ${n}`);
    assert.equal((await call('GET', '/api/v1/admin/owner/order-intents?state=needs_check', sa)).status, 200);
  });

  // ── Async backtests (Increment 4); the API must run with BACKTEST_JOBS_ENABLED=true ──
  await check('backtests: validation, ownership, and a job runs to an end state in the real app', async () => {
    assert.equal((await call('POST', '/api/v1/backtests', c1, { symbol: 'XAUUSD', strategyId: 'NOPE' })).status, 400);
    const input = { symbol: 'XAUUSD', strategyId: 'EMA_CROSS', fromDate: '2026-11-01', toDate: '2026-11-07', exitMode: 'ALL' };
    const created = await call('POST', '/api/v1/backtests', c1, input);
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.status, 'queued');
    const id = created.json.id;
    assert.equal((await call('GET', `/api/v1/backtests/${id}`, c2)).status, 404);
    assert.equal((await call('POST', `/api/v1/backtests/${id}/cancel`, c2)).status, 404);
    let job;
    for (let i = 0; i < 60; i += 1) {
      job = (await call('GET', `/api/v1/backtests/${id}`, c1)).json;
      if (['succeeded', 'failed'].includes(job.status)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.ok(['succeeded', 'failed'].includes(job.status), `still ${job.status}`);
    if (job.status === 'failed') assert.ok(job.error, 'a failed job carries a message');
    const list = await call('GET', '/api/v1/backtests', c1);
    assert.equal(list.status, 200);
    assert.ok(list.json.items.some((j) => j.id === id) && list.json.items.every((j) => !('result' in j)));
    assert.equal((await call('POST', `/api/v1/backtests/${id}/cancel`, c1)).status, 409);
  });

  await conn.close();
  for (const [s, n, d] of results) console.log(`${s}  ${n}${d ? `\n      ${d}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
