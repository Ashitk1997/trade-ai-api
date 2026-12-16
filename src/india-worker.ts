import * as dns from 'node:dns';

// Same DNS setup as main.ts.
dns.setDefaultResultOrder('ipv4first');
dns.setServers(['8.8.8.8', '8.8.4.4']);

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { IndiaWorkerModule } from './india/india-worker.module';

/** India trade engine. A separate process from the API: it opens no port and loads no forex module. */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(IndiaWorkerModule);
  app.enableShutdownHooks();
}

bootstrap().catch((error: unknown) => {
  // eslint-disable-next-line no-console
  console.error('India worker failed to start:', error instanceof Error ? error.message : error);
  process.exit(1);
});
