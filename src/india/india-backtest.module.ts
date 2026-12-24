import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { resolveEnvFiles } from '../config/env-files';
import { validateEnvironment } from '../config/env.validation';
import { BacktestRunner } from './backtest/backtest-runner.service';
import { FusionBacktestRunner } from './fusion/fusion-backtest-runner.service';
import { IndiaCoreModule } from './india-core.module';

/** One backtest as its own process (src/india-backtest.ts). No engine, no HTTP and no forex module. */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment, envFilePath: resolveEnvFiles() }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.getOrThrow<string>('MONGODB_URI'),
        serverSelectionTimeoutMS: 5000,
      }),
    }),
    IndiaCoreModule,
  ],
  providers: [BacktestRunner, FusionBacktestRunner],
})
export class IndiaBacktestModule {}
