import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AutoTradeSession, AutoTradeSessionSchema } from '../auto-trade/auto-trade.schema';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AlertAccessService } from './alerts/alert-access.service';
import { AlertReportService } from './alerts/alert-report.service';
import { AlertSender } from './alerts/alert-sender.service';
import { AlertsController } from './alerts/alerts.controller';
import { AlertsService } from './alerts/alerts.service';
import { BacktestController } from './backtest/backtest.controller';
import { BacktestService } from './backtest/backtest.service';
import { BrokerAdminController } from './broker/broker-admin.controller';
import { IndiaAccessService } from './common/india-access.service';
import { AccountsService } from './engine/accounts.service';
import { PositionReportService } from './engine/position-report.service';
import { TokenReminderService } from './engine/token-reminder.service';
import { TradeAlertService } from './engine/trade-alert.service';
import { TradingController } from './engine/trading.controller';
import { TradingService } from './engine/trading.service';
import { IndiaCoreModule } from './india-core.module';

/** HTTP side (/india/*). It never trades: the engine runs only in the India worker process. */
@Module({
  imports: [
    AuthModule, BillingModule, NotificationsModule, IndiaCoreModule,
    MongooseModule.forFeature([{ name: AutoTradeSession.name, schema: AutoTradeSessionSchema }]),
  ],
  controllers: [TradingController, BacktestController, AlertsController, BrokerAdminController],
  providers: [
    AccountsService, TradingService, IndiaAccessService, TokenReminderService, TradeAlertService, BacktestService,
    AlertAccessService, AlertSender, AlertsService, AlertReportService, PositionReportService,
  ],
})
export class IndiaModule {}
