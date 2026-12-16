/**
 * npm run dev:all: the API (nest start --watch) and the India worker in one terminal, as two processes.
 * The worker is restarted after each compile. Ctrl+C stops both.
 */
import { spawn } from 'node:child_process';
import { existsSync, statSync, watch } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = path.join(root, 'dist');
const workerJs = path.join(dist, 'india-worker.js');
const startedAt = Date.now();
const log = (text) => console.log(`[dev:all] ${text}`);
const run = (...args) => spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });

let worker;
let timer;
let stopping = false;

const api = run(path.join('node_modules', '@nestjs', 'cli', 'bin', 'nest.js'), 'start', '--watch');
api.on('exit', (code) => stop(code ?? 0));

function scheduleWorker(ms) {
  clearTimeout(timer);
  timer = setTimeout(startWorker, ms);
}

function startWorker() {
  if (stopping) return;
  if (worker) {
    worker.kill(); // its exit handler starts the new one
    return;
  }
  log('Starting the India worker.');
  const child = run('--enable-source-maps', workerJs);
  worker = child;
  child.on('exit', (code, signal) => {
    worker = undefined;
    if (stopping) return;
    if (signal) scheduleWorker(0);
    else {
      log(`India worker stopped (code ${code}). The API keeps running. Trying again in 15 seconds.`);
      scheduleWorker(15_000);
    }
  });
}

function stop(code) {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  worker?.kill();
  api.kill();
  process.exitCode = code;
  setTimeout(() => process.exit(code), 3_000).unref();
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// nest empties dist first, so wait for the new file before watching the folder.
const firstBuild = setInterval(() => {
  if (stopping) return clearInterval(firstBuild);
  if (!existsSync(workerJs) || statSync(workerJs).mtimeMs < startedAt) return;
  clearInterval(firstBuild);
  scheduleWorker(1_000);
  watch(dist, { recursive: true }, (_event, file) => {
    if (file?.endsWith('.js')) scheduleWorker(1_500);
  }).unref();
}, 500);
