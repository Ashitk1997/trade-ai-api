import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { MongooseModule } from '@nestjs/mongoose';
import { FusionAgentJournalController } from './journal.controller';
import { JournalService } from './journal.service';
import { TradeJournalEntry, TradeJournalSchema } from './schemas/trade-journal.schema';
import { CallAnalysis, CallAnalysisSchema } from './schemas/call-analysis.schema';
import { LearnedStrategy, LearnedStrategySchema } from './schemas/learned-strategy.schema';
import { FusionAgentMarketDataModule } from '../market-data/market-data.module';
import { FusionAgentLlmModule } from '../llm/llm.module';

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: TradeJournalEntry.name, schema: TradeJournalSchema },
      { name: CallAnalysis.name, schema: CallAnalysisSchema },
      { name: LearnedStrategy.name, schema: LearnedStrategySchema },
    ]),
    FusionAgentMarketDataModule,
    FusionAgentLlmModule,
  ],
  controllers: [FusionAgentJournalController],
  providers: [JournalService],
  exports: [JournalService],
})
export class FusionAgentJournalModule {}