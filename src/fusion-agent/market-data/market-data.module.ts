import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { MongooseModule } from '@nestjs/mongoose';
import { FusionAgentMarketDataController } from './market-data.controller';
import { MarketDataService } from './market-data.service';
import { FusionAgentMarketDataScheduler } from './market-data.scheduler';
import { MrpcClient } from './providers/mrpc/mrpc.client';
import { CandleRecord, CandleSchema } from './schemas/candle.schema';

@Module({
  imports: [AuthModule, MongooseModule.forFeature([{ name: CandleRecord.name, schema: CandleSchema }])],
  controllers: [FusionAgentMarketDataController],
  providers: [MarketDataService, MrpcClient, FusionAgentMarketDataScheduler],
  exports: [MarketDataService, MrpcClient],
})
export class FusionAgentMarketDataModule {}