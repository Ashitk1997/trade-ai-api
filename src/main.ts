import * as dns from 'node:dns';

// Cloudflare/Upstox often stalls on IPv6 from some ISP networks; prefer IPv4 for fetch/undici.
dns.setDefaultResultOrder('ipv4first');
dns.setServers(['8.8.8.8', '8.8.4.4']);

import 'reflect-metadata';
import { json } from 'express';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { AppModule } from './app.module';
import { expressCorsOriginDelegate } from './config/cors-origin.util';
import { processHasRole } from './modules/platform/process-roles';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true, rawBody: true });
  app.useWebSocketAdapter(new IoAdapter(app));
  const config = app.get(ConfigService);
  app.use(
    json({
      limit: '3mb',
      verify: (req, _res, buf) => {
        // Gateway webhooks sign the exact bytes, so keep them (Stripe, Razorpay, Cashfree, PayU).
        if (req.url?.includes('/billing/webhook/')) {
          (req as { rawBody?: Buffer }).rawBody = buf;
        }
      },
    }),
  );

  app.enableCors({
    origin: expressCorsOriginDelegate,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning'],
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();

  // Opt-in API docs. Off by default so production exposes nothing new unless configured.
  if (String(config.get('SWAGGER_ENABLED') ?? '').toLowerCase() === 'true') {
    const { DocumentBuilder, SwaggerModule } = await import('@nestjs/swagger');
    const docPath = String(config.get('SWAGGER_PATH') ?? 'api/docs').replace(/^\/+/, '');
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('TradeAI Pro API')
        .setDescription('Customer and admin API. Versioned endpoints live under /api/v1.')
        .setVersion('1')
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup(docPath, app, document, { jsonDocumentUrl: `${docPath}/json` });
  }

  const port = config.getOrThrow<number>('PORT');
  // A worker process (PROCESS_ROLES without "api") keeps HTTP for /health on localhost only.
  const host = processHasRole('api') ? '0.0.0.0' : '127.0.0.1';
  await app.listen(port, host);
  // eslint-disable-next-line no-console
  console.log(`Trade AI API listening on ${host}:${port}`);
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  // eslint-disable-next-line no-console
  console.error('Bootstrap failed:', message);
  process.exit(1);
});