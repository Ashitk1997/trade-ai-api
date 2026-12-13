import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AutoTradeModule } from '../auto-trade/auto-trade.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BrokersModule } from '../brokers/brokers.module';
import { BillingModule } from '../billing/billing.module';
import { TelegramAuthService } from './telegram-auth.service';
import { TelegramGroupDiscoveryService } from './telegram-group-discovery.service';
import { TelegramGroupListenerService } from './telegram-group-listener.service';
import { TelegramGroupSignalIngestService } from './telegram-group-signal-ingest.service';
import { TelegramGroupSignalExecutionService } from './telegram-group-signal-execution.service';
import { TelegramGroupSignalNotifierService } from './telegram-group-signal-notifier.service';
import { TelegramGroupMessageForwardService } from './telegram-group-message-forward.service';
import { TelegramGroupSignalsController } from './telegram-group-signals.controller';
import { TelegramGroupSignalsService } from './telegram-group-signals.service';
import { TelegramHistoryImportService } from './telegram-history-import.service';
import { TelegramTrailSlMonitor } from './telegram-trail-sl.monitor';
import { TelegramProfitProtectMonitor } from './telegram-profit-protect.monitor';
import { TelegramMtprotoClientService } from './telegram-mtproto-client.service';
import { TelegramIngestedSignal, TelegramIngestedSignalSchema } from './schemas/telegram-ingested-signal.schema';
import { TelegramSignalRevision, TelegramSignalRevisionSchema } from './schemas/telegram-signal-revision.schema';
import { TelegramSignalEditService } from './telegram-signal-edit.service';
import { TelegramOrderIntentService } from './telegram-order-intent.service';
import { TelegramSignalEditApplyService } from './telegram-signal-edit-apply.service';
import { TelegramOrderIntent, TelegramOrderIntentSchema } from './schemas/telegram-order-intent.schema';
import { SignalsV1Controller } from './signals-v1.controller';
import { TelegramParserTemplateService } from './telegram-parser-template.service';
import { TelegramParserTemplate, TelegramParserTemplateSchema } from './schemas/telegram-parser-template.schema';
import { TelegramMonitoredGroup, TelegramMonitoredGroupSchema } from './schemas/telegram-monitored-group.schema';
import { TelegramUserLink, TelegramUserLinkSchema } from './schemas/telegram-user-link.schema';
import { AlertSettingsDoc, AlertSettingsSchema } from '../fusion-agent/settings/schemas/alert-settings.schema';
import { AlertEvent, AlertEventSchema } from '../fusion-agent/alerts/schemas/alert-event.schema';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    BillingModule,
    AutoTradeModule,
    NotificationsModule,
    MongooseModule.forFeature([
      { name: TelegramUserLink.name, schema: TelegramUserLinkSchema },
      { name: TelegramMonitoredGroup.name, schema: TelegramMonitoredGroupSchema },
      { name: TelegramIngestedSignal.name, schema: TelegramIngestedSignalSchema },
      { name: TelegramSignalRevision.name, schema: TelegramSignalRevisionSchema },
      { name: TelegramOrderIntent.name, schema: TelegramOrderIntentSchema },
      { name: TelegramParserTemplate.name, schema: TelegramParserTemplateSchema },
      { name: AlertSettingsDoc.name, schema: AlertSettingsSchema },
      { name: AlertEvent.name, schema: AlertEventSchema },
    ]),
  ],
  controllers: [TelegramGroupSignalsController, SignalsV1Controller],
  providers: [
    TelegramMtprotoClientService,
    TelegramAuthService,
    TelegramGroupDiscoveryService,
    TelegramGroupListenerService,
    TelegramHistoryImportService,
    TelegramGroupSignalIngestService,
    TelegramGroupSignalNotifierService,
    TelegramGroupMessageForwardService,
    TelegramGroupSignalExecutionService,
    TelegramGroupSignalsService,
    TelegramTrailSlMonitor,
    TelegramProfitProtectMonitor,
    TelegramSignalEditService,
    TelegramOrderIntentService,
    TelegramSignalEditApplyService,
    TelegramParserTemplateService,
  ],
  exports: [
    TelegramGroupSignalsService,
    TelegramGroupSignalIngestService,
    TelegramGroupSignalExecutionService,
    TelegramGroupSignalNotifierService,
  ],
})
export class TelegramGroupSignalsModule {}