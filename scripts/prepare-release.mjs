/**
 * Production bundle in `release/` — upload to EC2, then:
 *   npm ci --omit=dev && node dist/main.js
 * (Run npm ci on the server so native deps like `sharp` match Linux.)
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = path.join(root, 'dist');
const releaseDir = path.join(root, 'release-api');
const mainJs = path.join(distDir, 'main.js');

if (!existsSync(mainJs)) {
  console.error('Missing dist/main.js — run `npm run build` first.');
  process.exit(1);
}

if (existsSync(releaseDir)) {
  rmSync(releaseDir, { recursive: true, force: true });
}
mkdirSync(releaseDir, { recursive: true });

cpSync(distDir, path.join(releaseDir, 'dist'), { recursive: true });
cpSync(path.join(root, 'package.json'), path.join(releaseDir, 'package.json'));
cpSync(path.join(root, 'package-lock.json'), path.join(releaseDir, 'package-lock.json'));
if (existsSync(path.join(root, '.env.example'))) {
  cpSync(path.join(root, '.env.example'), path.join(releaseDir, '.env.example'));
}
const firebaseSa = path.join(root, 'trade-ai-pro-firebase-service-account.json');
if (existsSync(firebaseSa)) {
  cpSync(firebaseSa, path.join(releaseDir, 'trade-ai-pro-firebase-service-account.json'));
}
const ecosystem = path.join(root, 'ecosystem.config.cjs');
if (existsSync(ecosystem)) {
  cpSync(ecosystem, path.join(releaseDir, 'ecosystem.config.cjs'));
}
const rotateScript = path.join(root, 'scripts', 'rotate-credentials.cjs');
if (existsSync(rotateScript)) {
  mkdirSync(path.join(releaseDir, 'scripts'), { recursive: true });
  cpSync(rotateScript, path.join(releaseDir, 'scripts', 'rotate-credentials.cjs'));
}
// Linux needs LF line endings, also when the release is built on Windows.
writeFileSync(
  path.join(releaseDir, 'deploy.sh'),
  readFileSync(path.join(root, 'scripts', 'deploy.sh'), 'utf8').replace(/\r\n/g, '\n'),
  'utf8',
);
const ecosystemSplit = path.join(root, 'ecosystem.split.example.cjs');
if (existsSync(ecosystemSplit)) {
  cpSync(ecosystemSplit, path.join(releaseDir, 'ecosystem.split.example.cjs'));
}

writeFileSync(
  path.join(releaseDir, 'RUN.txt'),
  [
    'Trade AI API — production folder',
    '',
    '1. cp .env.example .env  (here OR parent trade-ai-api/.env)',
    '   FIREBASE_SERVICE_ACCOUNT_PATH=./trade-ai-pro-firebase-service-account.json',
    '   (copy JSON here if prepare-release did not bundle it)',
    '2. bash deploy.sh   (installs dependencies, starts the API and the India worker, checks both)',
    '3. First time on a server only: pm2 startup',
    '',
    'Logs: pm2 logs trade-ai-api | pm2 logs trade-ai-india-worker',
    'Restart one: pm2 restart trade-ai-api | pm2 restart trade-ai-india-worker',
  ].join('\n'),
  'utf8',
);

console.log('API release ready: trade-ai-api/release-api/');
console.log('EC2: cd release-api && bash deploy.sh');
