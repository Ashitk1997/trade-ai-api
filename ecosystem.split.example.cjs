/**
 * EXPERIMENTAL two-process layout (Increment 3). The default ecosystem.config.cjs (one process, all roles)
 * stays the supported setup. Read docs/deployment.md "PM2 split" before using this file.
 *
 *   pm2 delete trade-ai-api; pm2 start ecosystem.split.example.cjs
 *
 * trade-ai-api      → HTTP API, socket gateway, live position streams, Telegram listener + bot polling.
 *                     Telegram stays here because API routes (group discovery, history import) use the same
 *                     GramJS session; splitting it out would open a second connection per session.
 * trade-ai-workers  → strategy loops, profit protect / trailing monitors, signal schedulers, terminal
 *                     manager, billing alerts, order-intent reconciler. HTTP on 127.0.0.1 only (/health).
 */
const path = require('node:path');
const fs = require('node:fs');

const releaseCwd = __dirname;
const envFile = [path.join(releaseCwd, '.env'), path.join(releaseCwd, '..', '.env')].find((f) => fs.existsSync(f));
const common = {
  script: 'dist/main.js',
  cwd: releaseCwd,
  instances: 1, // never more than 1 per app: several loops are not safe to run twice
  exec_mode: 'fork',
  autorestart: true,
  min_uptime: '10s',
  max_restarts: 15,
  kill_timeout: 10_000,
  ...(envFile ? { env_file: envFile } : {}),
};

module.exports = {
  apps: [
    {
      ...common,
      name: 'trade-ai-api',
      max_memory_restart: '800M',
      env: {
        NODE_ENV: 'production',
        PORT: 4000,
        PROCESS_ROLES: 'api,telegram',
        // Safety net during reloads and misconfiguration: one live listener per Telegram session.
        TELEGRAM_LISTENER_LEASES: 'true',
      },
    },
    {
      ...common,
      name: 'trade-ai-workers',
      max_memory_restart: '800M',
      env: {
        NODE_ENV: 'production',
        PORT: 4001,
        PROCESS_ROLES: 'execution-worker,position-worker,signal-worker,terminal-manager,billing-worker',
      },
    },
    {
      ...common,
      name: 'trade-ai-india-worker',
      script: 'dist/india-worker.js',
      max_memory_restart: '500M',
      env: { NODE_ENV: 'production' },
    },
  ],
};
