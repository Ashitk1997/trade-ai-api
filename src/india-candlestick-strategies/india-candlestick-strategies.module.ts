import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { DynamicTakeProfitService } from '../candlestick-strategies/core/dynamic-take-profit.service';
import { PipCalculationService } from '../candlestick-strategies/core/pip-calculation.service';
import { RiskRewardCalculationService } from '../candlestick-strategies/core/risk-reward.service';
import { SwingDetectionService } from '../candlestick-strategies/core/swing-detection.service';
import { TimeframeBasedSlService } from '../candlestick-strategies/core/timeframe-sl.service';
import { IndiaCandlestickScheduler } from './india-candlestick-scheduler';
import { IndiaCandlestickStrategiesController } from './india-candlestick-strategies.controller';
import { IndiaCandlestickStrategiesService } from './india-candlestick-strategies.service';
import { IndiaCandlestickTelegramService } from './india-candlestick-telegram.service';
import {
  IndiaCandlestickConfigRecord,
  IndiaCandlestickConfigSchema,
} from './schemas/india-candlestick-config.schema';
import {
  IndiaCandlestickPerformanceRecord,
  IndiaCandlestickPerformanceSchema,
} from './schemas/india-candlestick-performance.schema';
import {
  IndiaCandlestickSignalRecord,
  IndiaCandlestickSignalSchema,
} from './schemas/india-candlestick-signal.schema';
import { UpstoxConnectionService } from './upstox/upstox-connection.service';
import { UpstoxMarketDataService } from './upstox/upstox-market-data.service';

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: IndiaCandlestickConfigRecord.name, schema: IndiaCandlestickConfigSchema },
      { name: IndiaCandlestickSignalRecord.name, schema: IndiaCandlestickSignalSchema },
      { name: IndiaCandlestickPerformanceRecord.name, schema: IndiaCandlestickPerformanceSchema },
    ]),
  ],
  controllers: [IndiaCandlestickStrategiesController],
  providers: [
    UpstoxConnectionService,
    UpstoxMarketDataService,
    IndiaCandlestickStrategiesService,
    IndiaCandlestickScheduler,
    IndiaCandlestickTelegramService,
    PipCalculationService,
    TimeframeBasedSlService,
    SwingDetectionService,
    RiskRewardCalculationService,
    DynamicTakeProfitService,
  ],
  exports: [IndiaCandlestickStrategiesService],
})
export class IndiaCandlestickStrategiesModule {}