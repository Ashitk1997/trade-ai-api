import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AutoTradeSession, AutoTradeSessionSchema } from '../auto-trade/auto-trade.schema';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import {
  TelegramIngestedSignal,
  TelegramIngestedSignalSchema,
} from '../telegram-group-signals/schemas/telegram-ingested-signal.schema';
import { FcmPushService } from './fcm-push.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { NotificationRead, NotificationReadSchema } from './schemas/notification-read.schema';
import { PushDedup, PushDedupSchema } from './schemas/push-dedup.schema';
import { PushNotificationLog, PushNotificationLogSchema } from './schemas/push-notification-log.schema';
import { PushDevice, PushDeviceSchema } from './schemas/push-device.schema';
import { PushNotificationService } from './push-notification.service';
import { PushVoiceCacheService } from './push-voice-cache.service';
import { PushVoiceController } from './push-voice.controller';
import { PushVoiceService } from './push-voice.service';

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: AutoTradeSession.name, schema: AutoTradeSessionSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: TelegramIngestedSignal.name, schema: TelegramIngestedSignalSchema },
      { name: PushDevice.name, schema: PushDeviceSchema },
      { name: NotificationRead.name, schema: NotificationReadSchema },
      { name: PushDedup.name, schema: PushDedupSchema },
      { name: PushNotificationLog.name, schema: PushNotificationLogSchema },
    ]),
  ],
  controllers: [NotificationsController, PushVoiceController],
  providers: [
    NotificationsService,
    FcmPushService,
    PushNotificationService,
    PushVoiceService,
    PushVoiceCacheService,
  ],
  exports: [PushNotificationService, PushVoiceService],
})
export class NotificationsModule {}