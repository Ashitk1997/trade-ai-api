import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AutoTradeModule } from './auto-trade/auto-trade.module';
import { StrategiesModule } from './strategies/strategies.module';
import { AuthModule } from './auth/auth.module';
import { SymbolsModule } from './symbols/symbols.module';
import { BrokersModule } from './brokers/brokers.module';
import { RiskModule } from './risk/risk.module';
import { ExecutionModule } from './execution/execution.module';
import { RangeTradingModule } from './range-trading/range-trading.module';
import { BillingModule } from './billing/billing.module';
import { AdminModule } from './admin/admin.module';
import { ZoneBasketModule } from './zone-basket/zone-basket.module';
import { TelegramGroupSignalsModule } from './telegram-group-signals';
import { NewsModule } from './news';
import { MrpcScalpAnalysisModule } from './mrpc-scalp-analysis/mrpc-scalp-analysis.module';
import { NotificationsModule } from './notifications/notifications.module';
import { FusionAgentModule } from './fusion-agent/fusion-agent.module';
import { FusionDirectionModule } from './fusion-agent/direction/fusion-direction.module';
import { CandlestickStrategiesModule } from './candlestick-strategies/candlestick-strategies.module';
import { IndiaCandlestickStrategiesModule } from './india-candlestick-strategies/india-candlestick-strategies.module';
import { PositionModule } from './positions/position.module';
import { PlatformModule } from './modules/platform/platform.module';
import { TerminalsModule } from './modules/terminals/terminals.module';
import { CompanyBillingModule } from './modules/company-billing/company-billing.module';
import { TradingAuditModule } from './modules/audit/trading-audit.module';
import { BacktestJobsModule } from './modules/backtests/backtest-jobs.module';
import { validateEnvironment } from './config/env.validation';
import { HealthController } from './health/health.controller';

function resolveEnvFiles(): string[] {
  const cwd = process.cwd();
  return [
    join(cwd, '.env'),
    join(cwd, '.env.local'),
    join(cwd, '..', '.env'),
    join(cwd, '..', '.env.local'),
    join(cwd, '..', '..', '.env'),
    join(cwd, '..', '..', '.env.local'),
  ].filter((file) => existsSync(file));
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnvironment,
      envFilePath: resolveEnvFiles(),
    }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.getOrThrow<string>('MONGODB_URI'),
        serverSelectionTimeoutMS: 5000,
      }),
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [{
        ttl: config.getOrThrow<number>('THROTTLE_TTL_SECONDS') * 1000,
        limit: config.getOrThrow<number>('THROTTLE_LIMIT'),
      }],
    }),
    PlatformModule,
    AuthModule,
    SymbolsModule,
    BrokersModule,
    AutoTradeModule,
    StrategiesModule,
    RiskModule,
    ExecutionModule,
    RangeTradingModule,
    BillingModule,
    AdminModule,
    ZoneBasketModule,
    TelegramGroupSignalsModule,
    NewsModule,
    MrpcScalpAnalysisModule,
    NotificationsModule,
    FusionAgentModule,
    FusionDirectionModule,
    CandlestickStrategiesModule,
    IndiaCandlestickStrategiesModule,
    PositionModule,
    TerminalsModule,
    CompanyBillingModule,
    TradingAuditModule,
    BacktestJobsModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}