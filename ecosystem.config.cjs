/** PM2: cd release-api && npm ci --omit=dev && pm2 start ecosystem.config.cjs */
const path = require('node:path');
const fs = require('node:fs');

const releaseCwd = __dirname;
const envCandidates = [
  path.join(releaseCwd, '.env'),
  path.join(releaseCwd, '..', '.env'),
];
const envFile = envCandidates.find((file) => fs.existsSync(file));

module.exports = {
  apps: [
    {
      name: 'trade-ai-api',
      script: 'dist/main.js',
      cwd: releaseCwd,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '800M',
      min_uptime: '10s',
      max_restarts: 15,
      out_file: "/dev/null",
      error_file: "/home/ubuntu/.pm2/logs/trade-ai-api-error.log",
      ...(envFile ? { env_file: envFile } : {}),
      env: {
        NODE_ENV: 'production',
        PORT: 4000,
      },
    },
    {
      // India trade engine. Opens no port. Stopping or restarting it does not touch forex.
      name: 'trade-ai-india-worker',
      script: 'dist/india-worker.js',
      cwd: releaseCwd,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '500M',
      min_uptime: '10s',
      max_restarts: 15,
      out_file: "/dev/null",
      error_file: "/home/ubuntu/.pm2/logs/trade-ai-india-worker-error.log",
      ...(envFile ? { env_file: envFile } : {}),
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
