import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { MongooseModule } from '@nestjs/mongoose';
import { StrategiesService } from './strategies.service';
import { FusionAgentStrategiesController } from './strategies.controller';
import { LearnedStrategyAlertsService } from './learned-strategy-alerts.service';
import { LearnedStrategy, LearnedStrategySchema } from '../journal/schemas/learned-strategy.schema';
import { FusionAgentMarketDataModule } from '../market-data/market-data.module';

@Module({
  imports: [
    AuthModule,
    FusionAgentMarketDataModule,
    MongooseModule.forFeature([{ name: LearnedStrategy.name, schema: LearnedStrategySchema }]),
  ],
  controllers: [FusionAgentStrategiesController],
  providers: [StrategiesService, LearnedStrategyAlertsService],
  exports: [StrategiesService, LearnedStrategyAlertsService],
})
export class FusionAgentStrategiesModule {}