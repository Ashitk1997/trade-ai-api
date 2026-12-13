import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { TradeJournal, TradeJournalSchema } from '../auto-trade/trade-journal.schema';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { BrokersModule } from '../brokers/brokers.module';
import { StrategyAssignment, StrategyAssignmentSchema } from '../strategies/strategy-assignment.schema';
import { RiskValidationController } from './risk-validation.controller';
import { RiskValidationService } from './risk-validation.service';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    MongooseModule.forFeature([
      { name: StrategyAssignment.name, schema: StrategyAssignmentSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: TradeJournal.name, schema: TradeJournalSchema },
    ]),
  ],
  controllers: [RiskValidationController],
  providers: [RiskValidationService],
  exports: [RiskValidationService],
})
export class RiskModule {}
