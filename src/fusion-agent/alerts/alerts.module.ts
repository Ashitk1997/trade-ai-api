import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { MongooseModule } from '@nestjs/mongoose';
import { AutoTradeModule } from '../../auto-trade/auto-trade.module';
import { BrokersModule } from '../../brokers/brokers.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { FusionAgentAlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';
import { AlertEvent, AlertEventSchema } from './schemas/alert-event.schema';
import { TelegramService } from './telegram.service';
import { FusionAgentSentimentModule } from '../sentiment/sentiment.module';
import { FusionAgentSettingsModule } from '../settings/settings.module';
import { FusionAgentAlertsScheduler } from './alerts.scheduler';
import { FusionAgentMarketDataModule } from '../market-data/market-data.module';
import { FusionAgentStrategiesModule } from '../strategies/strategies.module';
import { AlertOutcomeService } from './alert-outcome.service';
import { AlertPerformanceService } from './alert-performance.service';
import { StoredPosition, StoredPositionSchema } from '../../positions/schemas/position.schema';
import { DailyReportService } from './daily-report.service';
import { DailyReportRun, DailyReportRunSchema } from './schemas/daily-report-run.schema';
import { TelegramGroupSignalsModule } from '../../telegram-group-signals/telegram-group-signals.module';
import { FusionAlertMt5Service } from './fusion-alert-mt5.service';
import { AlertSettingsDoc, AlertSettingsSchema } from '../settings/schemas/alert-settings.schema';

@Module({
  imports: [
    AuthModule,
    AutoTradeModule,
    BrokersModule,
    NotificationsModule,
    MongooseModule.forFeature([
      { name: AlertEvent.name, schema: AlertEventSchema },
      { name: DailyReportRun.name, schema: DailyReportRunSchema },
      { name: StoredPosition.name, schema: StoredPositionSchema },
      { name: AlertSettingsDoc.name, schema: AlertSettingsSchema },
    ]),
    FusionAgentSentimentModule,
    FusionAgentSettingsModule,
    FusionAgentMarketDataModule,
    FusionAgentStrategiesModule,
    TelegramGroupSignalsModule,
  ],
  controllers: [FusionAgentAlertsController],
  providers: [
    AlertsService,
    TelegramService,
    FusionAgentAlertsScheduler,
    AlertOutcomeService,
    AlertPerformanceService,
    DailyReportService,
    FusionAlertMt5Service,
  ],
  exports: [AlertsService, TelegramService],
})
export class FusionAgentAlertsModule {}