import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { BrokersModule } from '../brokers/brokers.module';
import { IndiaCoreModule } from '../india/india-core.module';
import { StrategiesModule } from '../strategies/strategies.module';
import { User, UserSchema } from '../users/user.schema';
import { PublicStrategyPerformanceController, StrategyPerformanceController } from './strategy-performance.controller';
import { StrategyPerformance, StrategyPerformanceSchema } from './strategy-performance.schema';
import { StrategyPerformanceService } from './strategy-performance.service';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    IndiaCoreModule,
    StrategiesModule,
    MongooseModule.forFeature([
      { name: StrategyPerformance.name, schema: StrategyPerformanceSchema },
      { name: User.name, schema: UserSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
    ]),
  ],
  // The public route first, so "public" is never read as anything else.
  controllers: [PublicStrategyPerformanceController, StrategyPerformanceController],
  providers: [StrategyPerformanceService],
})
export class StrategyPerformanceModule {}
