/**
 * Saved "D1" timeframes were stored as 16390 (MT5 H6). Rewrites them to 16408 (real D1) in
 * auto-trade sessions, their Telegram watches and strategy profiles.
 *
 * Dry run (default, read-only): node scripts/migrate-d1-timeframe.mjs [--env .env]
 * Apply:                        node scripts/migrate-d1-timeframe.mjs [--env .env] --apply
 * Stop the API before --apply: it rewrites the Telegram watch list while scanning.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

const OLD = 16390;
const D1 = 16408;
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const envFlag = args.indexOf('--env');
const envName = envFlag >= 0 ? args[envFlag + 1] : '.env';
if (!envName) throw new Error('--env needs a file name');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const uri = readFileSync(resolve(root, envName), 'utf8')
  .split(/\r?\n/)
  .find((row) => row.startsWith('MONGODB_URI='))
  ?.slice('MONGODB_URI='.length)
  .trim()
  .replace(/^(["'])(.*)\1$/, '$2');
if (!uri) throw new Error(`MONGODB_URI not found in ${envName}`);

const TARGETS = [
  { label: 'Auto-trade sessions', collection: 'autoTradeSessions', field: 'timeframe' },
  { label: 'Auto-trade Telegram timeframe', collection: 'autoTradeSessions', field: 'telegramTimeframe' },
  { label: 'Telegram watches (sessions)', collection: 'autoTradeSessions', field: 'telegramWatchStrategies.timeframe', array: true },
  { label: 'Strategy profiles', collection: 'strategyProfiles', field: 'timeframe' },
];

await mongoose.connect(uri, { serverSelectionTimeoutMS: 8_000 });
try {
  const db = mongoose.connection.db;
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} · ${envName} · ${mongoose.connection.host}/${db.databaseName}`);
  for (const { label, collection, field, array } of TARGETS) {
    const rows = db.collection(collection);
    const filter = { [field]: OLD };
    const found = await rows.countDocuments(filter);
    console.log(`${label}: ${found} of ${await rows.countDocuments()} documents with ${OLD}`);
    if (!apply || !found) continue;
    const result = array
      ? await rows.updateMany(
        filter,
        { $set: { 'telegramWatchStrategies.$[watch].timeframe': D1 } },
        { arrayFilters: [{ 'watch.timeframe': OLD }] },
      )
      : await rows.updateMany(filter, { $set: { [field]: D1 } });
    console.log(`  updated ${result.modifiedCount}`);
  }
} finally {
  await mongoose.disconnect();
}
