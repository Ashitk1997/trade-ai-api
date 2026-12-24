import * as dns from 'node:dns';

// Same DNS setup as main.ts.
dns.setDefaultResultOrder('ipv4first');
dns.setServers(['8.8.8.8', '8.8.4.4']);

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { BacktestRunner } from './india/backtest/backtest-runner.service';
import { FusionBacktestRunner } from './india/fusion/fusion-backtest-runner.service';
import { IndiaBacktestModule } from './india/india-backtest.module';

/** Calculates one backtest and ends. Started by the India worker: node india-backtest.js <backtest id> [strategy|fusion]. */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(IndiaBacktestModule, { logger: ['warn', 'error'] });
  if (process.argv[3] === 'fusion') await app.get(FusionBacktestRunner).run(process.argv[2]);
  else await app.get(BacktestRunner).run(process.argv[2]);
  await app.close();
}

bootstrap().then(
  () => process.exit(0),
  (error: unknown) => {
    // eslint-disable-next-line no-console
    console.error('India backtest failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
