import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { BrokersModule } from '../brokers/brokers.module';
import { ExecutionModule } from '../execution/execution.module';
import { RangeTradingModule } from '../range-trading/range-trading.module';
import { StrategyAssignment, StrategyAssignmentSchema } from '../strategies/strategy-assignment.schema';
import { AutoTradeController } from './auto-trade.controller';
import { AutoTradeScheduler } from './auto-trade.scheduler';
import { AutoTradeSession, AutoTradeSessionSchema } from './auto-trade.schema';
import { AutoTradeService } from './auto-trade.service';
import { TradeJournal, TradeJournalSchema } from './trade-journal.schema';
import { TradeJournalService } from './trade-journal.service';
import { TelegramAlertService } from './telegram-alert.service';
import { TelegramCommandService } from './telegram-command.service';
import { AutoTradeBrokerSyncService } from './auto-trade-broker-sync.service';
import { ZoneBasketModule } from '../zone-basket/zone-basket.module';
import { CandlePatternModule } from '../candle-pattern/candle-pattern.module';
import { NewsModule } from '../news';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    AuthModule,
    BillingModule,
    BrokersModule,
    NotificationsModule,
    ExecutionModule,
    RangeTradingModule,
    ZoneBasketModule,
    CandlePatternModule,
    forwardRef(() => NewsModule),
    MongooseModule.forFeature([
      { name: AutoTradeSession.name, schema: AutoTradeSessionSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: TradeJournal.name, schema: TradeJournalSchema },
      { name: StrategyAssignment.name, schema: StrategyAssignmentSchema },
    ]),
  ],
  controllers: [AutoTradeController],
  providers: [
    AutoTradeService,
    AutoTradeScheduler,
    TradeJournalService,
    TelegramAlertService,
    TelegramCommandService,
    AutoTradeBrokerSyncService,
  ],
  exports: [TelegramAlertService, TradeJournalService],
})
export class AutoTradeModule {}
