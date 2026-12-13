/**
 * Integration check for flexible plans, add-ons, plan-based feature access and the manual UPI flow,
 * against a REAL MongoDB. No broker, MRPC, Telegram or payment provider is called.
 *
 *   npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false
 *   INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_plans node scripts/integration/plans-access.integration.cjs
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
const { BillingPlanService } = req('billing/billing-plan.service.js');
const { BillingService } = req('billing/billing.service.js');
const { ManualPaymentService } = req('billing/manual-payment.service.js');
const { BillingPlanSchema } = req('billing/billing-plan.schema.js');
const { SubscriptionSchema } = req('billing/subscription.schema.js');
const { PaymentRequestSchema } = req('billing/payment-request.schema.js');
const { BrokerAccountSchema } = req('brokers/broker-account.schema.js');
const { StrategyAssignmentSchema } = req('strategies/strategy-assignment.schema.js');
const { AutoTradeSessionSchema } = req('auto-trade/auto-trade.schema.js');
const { PlanFeatureGuard, RequiresFeature } = req('billing/plan-feature.guard.js');
const { TelegramGroupSignalExecutionService } = req('telegram-group-signals/telegram-group-signal-execution.service.js');
const { Reflector } = require('@nestjs/core');

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error && (error.stack || error.message)]);
  }
}
const DAY = 86_400_000;
const SHOT = `data:image/png;base64,${'A'.repeat(64)}`;

async function main() {
  const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
  await conn.dropDatabase();
  const Plans = conn.model('BillingPlanRecord', BillingPlanSchema);
  const Subs = conn.model('Subscription', SubscriptionSchema);
  const Requests = conn.model('PaymentRequest', PaymentRequestSchema);
  const Brokers = conn.model('BrokerAccount', BrokerAccountSchema);
  const Assignments = conn.model('StrategyAssignment', StrategyAssignmentSchema);
  const AutoSessions = conn.model('AutoTradeSession', AutoTradeSessionSchema);
  await Promise.all([Plans.init(), Subs.init(), Requests.init()]);

  const env = { PLAN_FEATURE_ACCESS: 'true', MANUAL_PAYMENT_UPI_ID: 'owner@upi', BILLING_MODE: 'manual', MANUAL_PAYMENT_USD_INR: '84' };
  const config = { get: (k) => env[k] };
  const planSvc = new BillingPlanService(Plans);
  const billing = new BillingService(Subs, Brokers, Assignments, AutoSessions, planSvc, config);
  const manual = new ManualPaymentService(config, billing, Requests);
  const uid = () => new mongoose.Types.ObjectId().toString();
  const owner = uid();

  await check('start-up seed adds the Telegram plan and add-on hidden, and keeps owner edits on later starts', async () => {
    // An old catalog row, as stored before this change: no kind, no featureAccess.
    await Plans.collection.insertOne({ planId: 'pro', name: 'Pro', priceMonthlyUsd: 100, mt5Accounts: 2, strategies: 5, features: [], active: true, periodType: 'calendar_month', marketDaysInPeriod: 0, sortOrder: 1 });
    await planSvc.upsertCatalogPlans();
    const all = await planSvc.listAll();
    const ids = all.map((p) => p.id).sort();
    assert.deepEqual(ids, ['nexus', 'pro', 'starter', 'telegram', 'telegram_addon']);
    const tg = all.find((p) => p.id === 'telegram');
    const addon = all.find((p) => p.id === 'telegram_addon');
    assert.equal(tg.active, false);
    assert.equal(addon.kind, 'addon');
    assert.ok(all.find((p) => p.id === 'pro').featureAccess.includes('telegram_signals'));
    // The owner changes Pro; a restart must not reset it.
    await planSvc.updatePlan('pro', { priceMonthlyUsd: 120, featureAccess: ['auto_trade'] });
    await planSvc.upsertCatalogPlans();
    const pro = await planSvc.getPlan('pro');
    assert.equal(pro.priceMonthlyUsd, 120);
    assert.deepEqual(pro.featureAccess, ['auto_trade']);
    // Hidden plans and add-ons are not offered to customers.
    assert.ok(!(await planSvc.listPlans()).some((p) => p.id === 'telegram' || p.kind === 'addon'));
    assert.deepEqual(await planSvc.listAddons(), []);
    await planSvc.updatePlan('pro', { priceMonthlyUsd: 100, featureAccess: ['auto_trade', 'telegram_signals', 'candlestick', 'india_candlestick', 'backtest', 'reports'] });
  });

  await check('new free trial: Starter features + Telegram auto-trade for 1 day only', async () => {
    const sub = await billing.getSubscription(owner);
    assert.equal(sub.status, 'trialing');
    assert.equal(sub.addons.length, 1);
    assert.equal(sub.addons[0].planId, 'telegram_addon');
    assert.equal(sub.addons[0].source, 'trial');
    const left = new Date(sub.addons[0].currentPeriodEnd).getTime() - Date.now();
    assert.ok(left > DAY - 60_000 && left <= DAY, `trial add-on should last 1 day, has ${left} ms`);
    assert.ok(sub.features.includes('telegram_auto_trade'));
    assert.ok(sub.features.includes('auto_trade'));
    assert.ok(!sub.features.includes('fusion_agent'));
    // A day later the Telegram part ends; the rest of the trial does not.
    await Subs.updateOne({ userId: new mongoose.Types.ObjectId(owner) }, { $set: { 'addons.0.currentPeriodEnd': new Date(Date.now() - 1000) } });
    const later = await billing.getSubscription(owner);
    assert.ok(!later.features.includes('telegram_auto_trade'));
    assert.ok(later.features.includes('auto_trade'));
    assert.equal(await billing.hasFeature(owner, 'telegram_auto_trade'), false);
  });

  await check('enforcement off: every feature allowed (existing behaviour)', async () => {
    env.PLAN_FEATURE_ACCESS = 'false';
    try {
      assert.equal(await billing.hasFeature(owner, 'fusion_agent'), true);
    } finally {
      env.PLAN_FEATURE_ACCESS = 'true';
    }
  });

  await check('add-on cannot be bought until the owner sets a price and shows it', async () => {
    await assert.rejects(manual.quotePlan(owner, 'telegram_addon'), /Unknown plan/);
    await planSvc.updatePlan('telegram_addon', { active: true });
    await assert.rejects(manual.quotePlan(owner, 'telegram_addon'), /no price/);
    await planSvc.updatePlan('telegram_addon', { priceMonthlyUsd: 20 });
    const quote = await manual.quotePlan(owner, 'telegram_addon');
    assert.equal(quote.kind, 'addon');
    assert.equal(quote.amountInr, 1680);
  });

  let requestId;
  await check('UPI add-on purchase: approve once grants ~1 month; plan unchanged', async () => {
    const r = await manual.submit(owner, 'cust@example.com', { planId: 'telegram_addon', payerName: 'Cust', utr: 'UTR123456', screenshotDataUrl: SHOT });
    requestId = r.id;
    const before = await billing.getSubscription(owner);
    const [a, b] = await Promise.allSettled([
      manual.approve(uid(), requestId),
      manual.approve(uid(), requestId),
    ]);
    const ok = [a, b].filter((x) => x.status === 'fulfilled');
    assert.equal(ok.length, 1, 'exactly one approval succeeds');
    assert.match([a, b].find((x) => x.status === 'rejected').reason.message, /already reviewed/);
    const sub = await billing.getSubscription(owner);
    assert.equal(sub.planId, before.planId);
    const addon = sub.addons.find((x) => x.planId === 'telegram_addon');
    assert.equal(addon.source, 'payment');
    const days = (new Date(addon.currentPeriodEnd).getTime() - Date.now()) / DAY;
    assert.ok(days > 27 && days < 32, `about a month, got ${days}`);
    assert.ok(sub.features.includes('telegram_auto_trade'));
    const row = await Requests.findById(requestId).lean();
    assert.equal(row.kind, 'addon');
  });

  await check('second month of an active add-on extends from its current end', async () => {
    const before = (await billing.getSubscription(owner)).addons.find((x) => x.planId === 'telegram_addon').currentPeriodEnd;
    const r = await manual.submit(owner, 'cust@example.com', { planId: 'telegram_addon', payerName: 'Cust', utr: 'UTR654321', screenshotDataUrl: SHOT });
    await manual.approve(uid(), r.id);
    const after = (await billing.getSubscription(owner)).addons.find((x) => x.planId === 'telegram_addon').currentPeriodEnd;
    const gainDays = (new Date(after) - new Date(before)) / DAY;
    assert.ok(gainDays > 27 && gainDays < 32, `extended by ~1 month, got ${gainDays}`);
    const subDoc = await Subs.findOne({ userId: new mongoose.Types.ObjectId(owner) }).lean();
    assert.equal(subDoc.addons.filter((x) => x.planId === 'telegram_addon').length, 1, 'no duplicate add-on rows');
  });

  await check('standalone Telegram plan: bought by UPI, Telegram features only', async () => {
    const tgUser = uid();
    await billing.getSubscription(tgUser);
    await planSvc.updatePlan('telegram', { active: true, priceMonthlyUsd: 30 });
    const r = await manual.submit(tgUser, 'tg@example.com', { planId: 'telegram', payerName: 'Tg', utr: 'UTRTG0001', screenshotDataUrl: SHOT });
    await manual.approve(uid(), r.id);
    // Expire the trial add-on so only the plan counts.
    await Subs.updateOne({ userId: new mongoose.Types.ObjectId(tgUser) }, { $set: { 'addons.0.currentPeriodEnd': new Date(Date.now() - 1000) } });
    const sub = await billing.getSubscription(tgUser);
    assert.equal(sub.planId, 'telegram');
    assert.equal(sub.status, 'active');
    assert.deepEqual(sub.features, ['telegram_signals', 'telegram_auto_trade', 'reports']);
    assert.equal(sub.limits.mt5Accounts, 1);
    // Ends like any monthly plan.
    await Subs.updateOne({ userId: new mongoose.Types.ObjectId(tgUser) }, { $set: { currentPeriodEnd: new Date(Date.now() - 1000) } });
    assert.equal((await billing.getSubscription(tgUser)).status, 'past_due');
  });

  await check('an add-on cannot be selected as a plan; hiding a plan does not break its customers', async () => {
    await assert.rejects(billing.selectPlan(uid(), 'telegram_addon'), /add-on, not a plan/);
    const u = uid();
    await billing.selectPlan(u, 'nexus');
    await planSvc.updatePlan('nexus', { active: false });
    const sub = await billing.getSubscription(u);
    assert.equal(sub.planId, 'nexus');
    assert.ok(sub.features.includes('fusion_agent'));
    await planSvc.updatePlan('nexus', { active: true });
  });

  await check('owner: extend, set limits, change plan; Starter extends market days', async () => {
    const u = uid();
    await billing.selectPlan(u, 'pro');
    const end0 = new Date((await billing.getSubscription(u)).currentPeriodEnd);
    const { after } = await billing.adminUpdateSubscription(u, { extendDays: 10, mt5AccountLimit: 4 });
    assert.equal(Math.round((new Date(after.currentPeriodEnd) - end0) / DAY), 10);
    assert.equal(after.limits.mt5Accounts, 4);
    // Ended subscription extended → active again.
    await Subs.updateOne({ userId: new mongoose.Types.ObjectId(u) }, { $set: { status: 'past_due', currentPeriodEnd: new Date(Date.now() - DAY) } });
    const revived = (await billing.adminUpdateSubscription(u, { extendDays: 5 })).after;
    assert.equal(revived.status, 'active');
    assert.ok(new Date(revived.currentPeriodEnd).getTime() > Date.now() + 4 * DAY);
    const s = uid();
    const t0 = (await billing.getSubscription(s)).trial.marketDaysTotal;
    const t1 = (await billing.adminUpdateSubscription(s, { extendDays: 3 })).after.trial.marketDaysTotal;
    assert.equal(t1, t0 + 3);
    await assert.rejects(billing.adminUpdateSubscription(s, { planId: 'telegram_addon' }), /add-on, not a plan/);
  });

  await check('owner grants and revokes an add-on; plan creation validates ids and features', async () => {
    const u = uid();
    await billing.selectPlan(u, 'pro');
    await Subs.updateOne({ userId: new mongoose.Types.ObjectId(u) }, { $set: { addons: [] } });
    assert.equal(await billing.hasFeature(u, 'telegram_auto_trade'), false);
    await billing.grantAddon(u, 'telegram_addon', { source: 'admin', days: 7 });
    assert.equal(await billing.hasFeature(u, 'telegram_auto_trade'), true);
    await billing.revokeAddon(u, 'telegram_addon');
    assert.equal(await billing.hasFeature(u, 'telegram_auto_trade'), false);
    await assert.rejects(billing.revokeAddon(uid(), 'telegram_addon'), /does not have/);
    await assert.rejects(planSvc.createPlan({ planId: 'Bad Id', kind: 'plan', name: 'x' }), /planId/);
    await assert.rejects(planSvc.createPlan({ planId: 'gold_pro', kind: 'plan', name: 'Gold', featureAccess: ['nope'] }), /unknown feature/);
    const created = await planSvc.createPlan({ planId: 'pro_yearly', kind: 'plan', name: 'Pro Yearly', priceMonthlyUsd: 80, featureAccess: ['auto_trade'] });
    assert.equal(created.active, false, 'new plans start hidden');
    await assert.rejects(planSvc.createPlan({ planId: 'pro_yearly', kind: 'plan', name: 'Again' }), /already exists/);
  });

  await check('route guard: blocks enabling without the feature; allows disabling, other plans, super admin', async () => {
    class Target { enable() {} run() {} }
    const d1 = Object.getOwnPropertyDescriptor(Target.prototype, 'enable');
    RequiresFeature('telegram_auto_trade', { onlyWhenEnabling: true })(Target.prototype, 'enable', d1);
    const d2 = Object.getOwnPropertyDescriptor(Target.prototype, 'run');
    RequiresFeature('fusion_agent')(Target.prototype, 'run', d2);
    const guard = new PlanFeatureGuard(new Reflector(), { get: () => billing });
    const ctx = (handler, user, body) => ({
      getHandler: () => handler,
      getClass: () => Target,
      switchToHttp: () => ({ getRequest: () => ({ user, body }) }),
    });
    const starter = uid();
    await billing.getSubscription(starter);
    await Subs.updateOne({ userId: new mongoose.Types.ObjectId(starter) }, { $set: { addons: [] } });
    const user = { id: starter, role: 'user' };
    await assert.rejects(guard.canActivate(ctx(Target.prototype.enable, user, { enabled: true })), (e) => e.getStatus() === 403 && e.getResponse().code === 'PLAN_FEATURE_REQUIRED');
    assert.equal(await guard.canActivate(ctx(Target.prototype.enable, user, { enabled: false })), true);
    await assert.rejects(guard.canActivate(ctx(Target.prototype.run, user, {})), (e) => e.getStatus() === 403);
    assert.equal(await guard.canActivate(ctx(Target.prototype.run, { id: starter, role: 'super_admin' }, {})), true);
    await billing.grantAddon(starter, 'telegram_addon', { source: 'admin', days: 1 });
    assert.equal(await guard.canActivate(ctx(Target.prototype.enable, user, { enabled: true })), true);
    env.PLAN_FEATURE_ACCESS = 'false';
    try {
      assert.equal(await guard.canActivate(ctx(Target.prototype.run, user, {})), true);
    } finally {
      env.PLAN_FEATURE_ACCESS = 'true';
    }
  });

  await check('automated entries: Telegram needs telegram_auto_trade, Fusion needs fusion_agent (fail-open on errors)', async () => {
    const svc = Object.create(TelegramGroupSignalExecutionService.prototype);
    svc.billing = billing;
    svc.config = config;
    svc.logger = { warn: () => undefined, log: () => undefined };
    const u = uid();
    await billing.selectPlan(u, 'pro');
    assert.match(await svc.automationBlockedReason(u, 'telegram_auto_trade'), /Telegram auto-trade/);
    assert.match(await svc.automationBlockedReason(u, 'fusion_agent'), /Fusion/);
    await billing.grantAddon(u, 'telegram_addon', { source: 'admin', days: 1 });
    assert.equal(await svc.automationBlockedReason(u, 'telegram_auto_trade'), undefined);
    svc.billing = { hasFeature: async () => { throw new Error('db down'); } };
    assert.equal(await svc.automationBlockedReason(u, 'telegram_auto_trade'), undefined);
  });

  await conn.dropDatabase();
  await conn.close();
  for (const [s, n, d] of results) console.log(`${s}  ${n}${d ? `\n      ${String(d).split('\n').slice(0, 6).join('\n      ')}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
