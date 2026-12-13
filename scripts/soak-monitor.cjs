/**
 * Read-only soak-test monitor for a DEMO / staging deployment (72-hour run; see docs/soak-test.md).
 * Every interval it reads /health of each process and counts problem states in MongoDB, appends one JSON
 * line per sample to the report file, and prints alerts when a threshold is crossed.
 * It never writes to MongoDB, never calls a broker, and never sends an order.
 *
 *   MONGODB_URI=mongodb://.../tradeai_staging \
 *   HEALTH_URLS=http://127.0.0.1:4000/health,http://127.0.0.1:4001/health \
 *   node scripts/soak-monitor.cjs --hours 72 --interval-min 5 --out soak-report.jsonl
 *
 *   node scripts/soak-monitor.cjs --summarize soak-report.jsonl     (print the summary of a finished run)
 *
 * Refuses a database name containing "prod" unless --allow-prod is given (it is read-only, but a soak test
 * belongs on demo data).
 */
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};

const THRESHOLDS = {
  memoryGrowthMb: 300, // rss growth from the first sample
  restartsAllowed: 0, // uptime going backwards on any process
  terminalsInError: 0,
  intentsNeedingCheck: 0, // unknown / not_found / unresolved order intents created during the run
  auditErrorsPerHour: 20,
  signalsFailedPerHour: 10,
};

function summarize(file) {
  const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  if (rows.length === 0) {
    console.log('No samples.');
    return 1;
  }
  const first = rows[0];
  const last = rows[rows.length - 1];
  const hours = (new Date(last.at) - new Date(first.at)) / 3_600_000;
  const alerts = rows.flatMap((r) => r.alerts.map((a) => `${r.at}  ${a}`));
  const perProcess = {};
  for (const r of rows) {
    for (const h of r.health) {
      const p = (perProcess[h.url] ??= { samples: 0, down: 0, maxRss: 0, firstRss: undefined, restarts: 0 });
      p.samples += 1;
      if (!h.ok) p.down += 1;
      if (h.rssMb) {
        p.firstRss ??= h.rssMb;
        p.maxRss = Math.max(p.maxRss, h.rssMb);
      }
      if (h.restarted) p.restarts += 1;
    }
  }
  console.log(`Samples: ${rows.length} over ${hours.toFixed(1)} h (${first.at} → ${last.at})`);
  for (const [url, p] of Object.entries(perProcess)) {
    console.log(`  ${url}: down ${p.down}/${p.samples} samples · restarts ${p.restarts} · rss ${p.firstRss ?? '?'} → max ${p.maxRss} MB`);
  }
  console.log(`  Final counts: ${JSON.stringify(last.counts)}`);
  console.log(`Alerts: ${alerts.length}`);
  for (const a of alerts.slice(0, 50)) console.log(`  ${a}`);
  const passed = alerts.length === 0 && hours >= Number(arg('--min-hours', arg('--hours', 72))) * 0.99;
  console.log(passed ? 'RESULT: PASS' : 'RESULT: NOT PASSED (alerts present or run shorter than required)');
  return passed ? 0 : 1;
}

async function main() {
  const summaryFile = arg('--summarize');
  if (summaryFile) process.exit(summarize(summaryFile));

  const mongoose = require(path.resolve('node_modules/mongoose'));
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is required.');
    process.exit(2);
  }
  const dbName = (uri.split('?')[0].split('/').pop() || '').toLowerCase();
  if (dbName.includes('prod') && !args.includes('--allow-prod')) {
    console.error(`Refusing database "${dbName}": run the soak test on demo/staging data (or pass --allow-prod).`);
    process.exit(2);
  }
  const urls = String(process.env.HEALTH_URLS || 'http://127.0.0.1:4000/health').split(',').map((u) => u.trim()).filter(Boolean);
  const hours = Number(arg('--hours', 72));
  const intervalMs = Number(arg('--interval-min', 5)) * 60_000;
  const out = path.resolve(arg('--out', 'soak-report.jsonl'));
  const startedAt = new Date();
  const endAt = startedAt.getTime() + hours * 3_600_000;

  const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10_000, readPreference: 'secondaryPreferred' }).asPromise();
  const db = conn.db;
  const count = async (collection, filter) => {
    try {
      return await db.collection(collection).countDocuments(filter);
    } catch {
      return null;
    }
  };
  const baseline = { rss: {}, uptime: {} };
  console.log(`Soak monitor: ${hours} h, every ${intervalMs / 60_000} min → ${out}`);

  for (;;) {
    const at = new Date();
    const hourAgo = new Date(at.getTime() - 3_600_000);
    const alerts = [];
    const health = [];
    for (const url of urls) {
      let row = { url, ok: false };
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        const j = await res.json();
        row = {
          url,
          ok: res.ok && j.status === 'ok',
          pid: j.pid,
          uptime: j.uptimeSeconds,
          rssMb: j.memoryMb?.rss,
          roles: j.roles,
          managerError: j.terminalManager?.lastPassError ?? null,
        };
      } catch (error) {
        row.error = String(error && error.message).slice(0, 120);
      }
      if (!row.ok) alerts.push(`${url} unhealthy${row.error ? `: ${row.error}` : ''}`);
      if (row.uptime !== undefined) {
        const prev = baseline.uptime[url];
        if (prev !== undefined && row.uptime < prev) {
          row.restarted = true;
          alerts.push(`${url} restarted (uptime ${prev}s → ${row.uptime}s)`);
        }
        baseline.uptime[url] = row.uptime;
      }
      if (row.rssMb) {
        baseline.rss[url] ??= row.rssMb;
        if (row.rssMb - baseline.rss[url] > THRESHOLDS.memoryGrowthMb) {
          alerts.push(`${url} memory grew ${row.rssMb - baseline.rss[url]} MB since start (now ${row.rssMb} MB)`);
        }
      }
      if (row.managerError) alerts.push(`${url} terminal manager error: ${String(row.managerError).slice(0, 120)}`);
      health.push(row);
    }

    const counts = {
      terminalsInError: await count('terminalSessions', { connectionStatus: 'error' }),
      terminalsReconnecting: await count('terminalSessions', { connectionStatus: 'reconnecting' }),
      intentsNeedingCheck: await count('telegramOrderIntents', {
        state: { $in: ['unknown', 'not_found', 'unresolved'] }, createdAt: { $gte: startedAt },
      }),
      intentsStuckSending: await count('telegramOrderIntents', {
        state: 'sending', createdAt: { $lt: new Date(at.getTime() - 15 * 60_000) },
      }),
      auditErrorsLastHour: await count('tradingAuditLogs', { outcome: 'error', createdAt: { $gte: hourAgo } }),
      signalsFailedLastHour: await count('telegram_ingested_signals', {
        tradeExecutionError: { $exists: true, $nin: [null, ''] }, updatedAt: { $gte: hourAgo },
      }),
      executionJobsUnknown: await count('executionJobs', { state: 'unknown' }),
    };
    if (counts.terminalsInError > THRESHOLDS.terminalsInError) alerts.push(`${counts.terminalsInError} terminal(s) in error`);
    if (counts.intentsNeedingCheck > THRESHOLDS.intentsNeedingCheck) alerts.push(`${counts.intentsNeedingCheck} order intent(s) need a manual check`);
    if (counts.intentsStuckSending > 0) alerts.push(`${counts.intentsStuckSending} order intent(s) stuck in "sending" > 15 min (reconciler not running?)`);
    if (counts.auditErrorsLastHour > THRESHOLDS.auditErrorsPerHour) alerts.push(`${counts.auditErrorsLastHour} failed API trading actions in the last hour`);
    if (counts.signalsFailedLastHour > THRESHOLDS.signalsFailedPerHour) alerts.push(`${counts.signalsFailedLastHour} Telegram signal executions failed in the last hour`);

    fs.appendFileSync(out, `${JSON.stringify({ at: at.toISOString(), health, counts, alerts })}\n`);
    const line = `${at.toISOString()}  ${health.map((h) => `${h.ok ? 'ok' : 'DOWN'}${h.rssMb ? ` ${h.rssMb}MB` : ''}`).join(' | ')}  ${alerts.length ? `ALERTS: ${alerts.join('; ')}` : 'no alerts'}`;
    console.log(line);

    if (Date.now() + intervalMs > endAt) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  await conn.close();
  process.exit(summarize(out));
}

main().catch((error) => {
  console.error(`Soak monitor failed: ${error && error.message}`);
  process.exit(1);
});
