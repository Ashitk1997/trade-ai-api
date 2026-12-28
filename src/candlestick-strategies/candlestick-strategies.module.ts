import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BrokersModule } from '../brokers/brokers.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { CandlestickDailyReportService } from './candlestick-daily-report.service';
import { CandlestickStrategiesController } from './candlestick-strategies.controller';
import { CandlestickStrategiesScheduler } from './candlestick-strategies.scheduler';
import { CandlestickStrategiesService } from './candlestick-strategies.service';
import { CandlestickTelegramAlertService } from './candlestick-telegram-alert.service';
import { PublicMarketBarsService } from '../strategies/public-market-bars.service';
import { DynamicTakeProfitService } from './core/dynamic-take-profit.service';
import { PipCalculationService } from './core/pip-calculation.service';
import { RiskRewardCalculationService } from './core/risk-reward.service';
import { SwingDetectionService } from './core/swing-detection.service';
import { TimeframeBasedSlService } from './core/timeframe-sl.service';
import {
  CandlestickSignalRecord,
  CandlestickSignalSchema,
} from './schemas/candlestick-signal.schema';
import {
  CandlestickStrategyConfigRecord,
  CandlestickStrategyConfigSchema,
} from './schemas/candlestick-strategy-config.schema';
import {
  StrategyDailyReportRecord,
  StrategyDailyReportSchema,
} from './schemas/strategy-daily-report.schema';
import {
  StrategyPerformanceRecord,
  StrategyPerformanceSchema,
} from './schemas/strategy-performance.schema';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    MongooseModule.forFeature([
      { name: CandlestickStrategyConfigRecord.name, schema: CandlestickStrategyConfigSchema },
      { name: CandlestickSignalRecord.name, schema: CandlestickSignalSchema },
      { name: StrategyPerformanceRecord.name, schema: StrategyPerformanceSchema },
      { name: StrategyDailyReportRecord.name, schema: StrategyDailyReportSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
    ]),
  ],
  controllers: [CandlestickStrategiesController],
  providers: [
    CandlestickStrategiesService,
    CandlestickStrategiesScheduler,
    CandlestickTelegramAlertService,
    CandlestickDailyReportService,
    PipCalculationService,
    TimeframeBasedSlService,
    SwingDetectionService,
    RiskRewardCalculationService,
    DynamicTakeProfitService,
    PublicMarketBarsService,
  ],
  exports: [CandlestickStrategiesService],
})
export class CandlestickStrategiesModule {}