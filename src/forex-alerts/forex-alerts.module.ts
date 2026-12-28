import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AutoTradeSession, AutoTradeSessionSchema } from '../auto-trade/auto-trade.schema';
import { BillingModule } from '../billing/billing.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { BrokersModule } from '../brokers/brokers.module';
import {
  CandlestickStrategyConfigRecord, CandlestickStrategyConfigSchema,
} from '../candlestick-strategies/schemas/candlestick-strategy-config.schema';
import { AlertSender } from '../india/alerts/alert-sender.service';
import { PublicMarketBarsService } from '../strategies/public-market-bars.service';
import { User, UserSchema } from '../users/user.schema';
import { ForexAlertAccess } from './forex-alert-access.service';
import { ForexAlertEngineService } from './forex-alert-engine.service';
import { ForexAlertReportService } from './forex-alert-report.service';
import {
  ForexAlertChannel, ForexAlertChannelSchema, ForexAlertSetting, ForexAlertSettingSchema, ForexAlertSignal, ForexAlertSignalSchema,
} from './forex-alert.schemas';
import { ForexAlertsController } from './forex-alerts.controller';
import { ForexAlertsService } from './forex-alerts.service';
import { ForexMarketService } from './forex-market.service';
import {
  ForexBarSnapshot, ForexBarSnapshotSchema, ForexFeedState, ForexFeedStateSchema, ForexFreeMinute, ForexFreeMinuteSchema,
} from './free-forex.schemas';
import { FreeForexService } from './free-forex.service';

/** Telegram alerts (paid + free group) and the daily report of every forex strategy. */
@Module({
  imports: [
    AuthModule,
    BillingModule,
    BrokersModule,
    MongooseModule.forFeature([
      { name: ForexAlertChannel.name, schema: ForexAlertChannelSchema },
      { name: ForexAlertSetting.name, schema: ForexAlertSettingSchema },
      { name: ForexAlertSignal.name, schema: ForexAlertSignalSchema },
      { name: ForexFreeMinute.name, schema: ForexFreeMinuteSchema },
      { name: ForexBarSnapshot.name, schema: ForexBarSnapshotSchema },
      { name: ForexFeedState.name, schema: ForexFeedStateSchema },
      { name: CandlestickStrategyConfigRecord.name, schema: CandlestickStrategyConfigSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: AutoTradeSession.name, schema: AutoTradeSessionSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [ForexAlertsController],
  providers: [
    ForexAlertsService, ForexAlertEngineService, ForexAlertReportService, ForexAlertAccess, ForexMarketService, AlertSender,
    FreeForexService, PublicMarketBarsService,
  ],
})
export class ForexAlertsModule {}
