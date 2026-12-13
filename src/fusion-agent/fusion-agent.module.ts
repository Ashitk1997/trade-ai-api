import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BrokersModule } from '../brokers/brokers.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { FusionAgentLlmModule } from './llm/llm.module';
import { FusionAgentMarketDataModule } from './market-data/market-data.module';
import { FusionAgentSentimentModule } from './sentiment/sentiment.module';
import { FusionAgentStrategiesModule } from './strategies/strategies.module';
import { FusionAgentSettingsModule } from './settings/settings.module';
import { FusionAgentJournalModule } from './journal/journal.module';
import { FusionAgentAlertsModule } from './alerts/alerts.module';
import { FusionAgentNewsModule } from './news/news.module';
import { FusionAgentStatusController } from './fusion-agent-status.controller';
import { FusionAgentSettingsController } from './settings/settings.controller';
import { CandleRecord, CandleSchema } from './market-data/schemas/candle.schema';
import { TradeJournalEntry, TradeJournalSchema } from './journal/schemas/trade-journal.schema';
import { AlertEvent, AlertEventSchema } from './alerts/schemas/alert-event.schema';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    NotificationsModule,
    MongooseModule.forFeature([
      { name: CandleRecord.name, schema: CandleSchema },
      { name: TradeJournalEntry.name, schema: TradeJournalSchema },
      { name: AlertEvent.name, schema: AlertEventSchema },
    ]),
    FusionAgentLlmModule,
    FusionAgentMarketDataModule,
    FusionAgentSettingsModule,
    FusionAgentSentimentModule,
    FusionAgentStrategiesModule,
    FusionAgentJournalModule,
    FusionAgentAlertsModule,
    FusionAgentNewsModule,
  ],
  controllers: [FusionAgentStatusController, FusionAgentSettingsController],
})
export class FusionAgentModule {}