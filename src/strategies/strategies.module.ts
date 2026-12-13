import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { BrokersModule } from '../brokers/brokers.module';
import { StrategiesController } from './strategies.controller';
import { PublicMarketBarsService } from './public-market-bars.service';
import { StrategiesService } from './strategies.service';
import { MetaRpcTickStreamService } from './metarpc-tick-stream.service';
import { StrategyAssignment, StrategyAssignmentSchema } from './strategy-assignment.schema';
import { StrategyDefinitionRecord, StrategyDefinitionSchema } from './strategy-definition.schema';
import { StrategyLibraryController } from './strategy-library.controller';
import { StrategyLibraryService } from './strategy-library.service';
import { StrategyProfile, StrategyProfileSchema } from './strategy-profile.schema';

@Module({
  imports: [
    AuthModule,
    BillingModule,
    BrokersModule,
    MongooseModule.forFeature([
      { name: StrategyProfile.name, schema: StrategyProfileSchema },
      { name: StrategyDefinitionRecord.name, schema: StrategyDefinitionSchema },
      { name: StrategyAssignment.name, schema: StrategyAssignmentSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
    ]),
  ],
  controllers: [StrategiesController, StrategyLibraryController],
  providers: [StrategiesService, StrategyLibraryService, MetaRpcTickStreamService, PublicMarketBarsService],
  exports: [StrategiesService, StrategyLibraryService],
})
export class StrategiesModule {}
