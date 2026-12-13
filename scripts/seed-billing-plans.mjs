/**
 * Upserts catalog billing plans into MongoDB (billing_plans).
 * Usage: node scripts/seed-billing-plans.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

function loadMongoUri() {
  const envPath = join(root, '.env');
  if (existsSync(envPath)) {
    const line = readFileSync(envPath, 'utf8')
      .split(/\r?\n/)
      .find((row) => row.startsWith('MONGODB_URI='));
    if (line) {
      const value = line.slice('MONGODB_URI='.length).trim();
      if (value) return value;
    }
  }
  return process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/tradeai_pro';
}

/** Keep in sync with src/billing/billing-plans.defaults.ts */
const CATALOG_PLANS = [
  {
    planId: 'starter',
    name: 'Starter',
    priceMonthlyInr: 4200,
    mt5Accounts: 1,
    strategies: 2,
    periodType: 'market_days',
    marketDaysInPeriod: 10,
    sortOrder: 0,
    highlighted: false,
    features: [
      '1 MT5 account · 2 strategies',
      '10 market-open days (Sat–Sun excluded)',
      'Upgrade to Pro anytime',
    ],
  },
  {
    planId: 'pro',
    name: 'Pro',
    priceMonthlyInr: 8400,
    mt5Accounts: 2,
    strategies: 5,
    periodType: 'calendar_month',
    marketDaysInPeriod: 0,
    sortOrder: 1,
    highlighted: true,
    features: ['2 MT5 accounts · 5 strategies', '1 calendar month', 'Live auto-trade & Telegram'],
  },
  {
    planId: 'nexus',
    name: 'Nexus AI',
    priceMonthlyInr: 21000,
    mt5Accounts: 5,
    strategies: 10,
    periodType: 'calendar_month',
    marketDaysInPeriod: 0,
    sortOrder: 2,
    highlighted: false,
    features: ['5 MT5 accounts · 10 strategies', '1 calendar month', 'Multi-account orchestration'],
  },
];

const uri = loadMongoUri();

async function main() {
  await mongoose.connect(uri);
  const coll = mongoose.connection.collection('billing_plans');
  const now = new Date();
  for (const seed of CATALOG_PLANS) {
    const result = await coll.updateOne(
      { planId: seed.planId },
      {
        $set: { ...seed, active: true, updatedAt: now },
        $unset: { priceMonthlyUsd: '' },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    const action = result.upsertedCount ? 'inserted' : result.modifiedCount ? 'updated' : 'unchanged';
    console.log(`${seed.planId}: ${action} — ₹${seed.priceMonthlyInr}, ${seed.mt5Accounts} MT5, ${seed.strategies} strategies`);
  }
  const rows = await coll.find({}).project({ planId: 1, priceMonthlyInr: 1, mt5Accounts: 1, strategies: 1, periodType: 1, marketDaysInPeriod: 1 }).sort({ sortOrder: 1 }).toArray();
  console.log('\nCurrent billing_plans:', JSON.stringify(rows, null, 2));
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});