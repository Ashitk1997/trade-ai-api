import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BrokersModule } from '../brokers/brokers.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { RangeTradingController } from './range-trading.controller';
import { RangeTradingService } from './range-trading.service';
import { RangeBacktestResultRecord, RangeBacktestResultSchema } from './schemas/range-backtest-result.schema';
import { RangeExecutionLogRecord, RangeExecutionLogSchema } from './schemas/range-execution-log.schema';
import { RangeSignalRecord, RangeSignalSchema } from './schemas/range-signal.schema';
import { RangeStrategyConfigRecord, RangeStrategyConfigSchema } from './schemas/range-strategy-config.schema';
import { RangeTradeRecord, RangeTradeSchema } from './schemas/range-trade.schema';
import { RangeZoneRecord, RangeZoneSchema } from './schemas/range-zone.schema';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    MongooseModule.forFeature([
      { name: RangeZoneRecord.name, schema: RangeZoneSchema },
      { name: RangeSignalRecord.name, schema: RangeSignalSchema },
      { name: RangeTradeRecord.name, schema: RangeTradeSchema },
      { name: RangeStrategyConfigRecord.name, schema: RangeStrategyConfigSchema },
      { name: RangeBacktestResultRecord.name, schema: RangeBacktestResultSchema },
      { name: RangeExecutionLogRecord.name, schema: RangeExecutionLogSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
    ]),
  ],
  controllers: [RangeTradingController],
  providers: [RangeTradingService],
  exports: [RangeTradingService],
})
export class RangeTradingModule {}
