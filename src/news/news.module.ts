import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BrokersModule } from '../brokers/brokers.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { FmpNewsProvider } from './providers/fmp-news.provider';
import { TradingEconomicsNewsProvider } from './providers/trading-economics-news.provider';
import { EconomicNews, EconomicNewsSchema } from './schemas/economic-news.schema';
import { NewsAuditLog, NewsAuditLogSchema } from './schemas/news-audit-log.schema';
import { NewsRiskSettings, NewsRiskSettingsSchema } from './schemas/news-risk-settings.schema';
import { NewsSyncState, NewsSyncStateSchema } from './schemas/news-sync-state.schema';
import { NewsCalendarService } from './news-calendar.service';
import { NewsConfigService } from './news-config.service';
import { NewsController } from './news.controller';
import { NewsRiskFilterService } from './news-risk-filter.service';
import { NewsSyncScheduler } from './news-sync.scheduler';
import { NewsSyncService } from './news-sync.service';
import { NewsImpact, NewsImpactSchema } from './schemas/news-impact.schema';
import { NewsNotificationDedup, NewsNotificationDedupSchema } from './schemas/news-notification-dedup.schema';
import { NewsImpactService } from './news-impact.service';
import { NewsMacroBarsService } from './news-macro-bars.service';
import { NewsMarketConfirmationService } from './news-market-confirmation.service';
import { NewsNotificationService } from './news-notification.service';
import { NewsAlertScheduler } from './news-alert.scheduler';
import { NewsHistoricalSnapshot, NewsHistoricalSnapshotSchema } from './schemas/news-historical-snapshot.schema';
import { NewsHistoricalService } from './news-historical.service';
import { NewsVolatilityService } from './news-volatility.service';
import { NewsFomcTextService } from './news-fomc-text.service';
import { NewsBacktestService } from './news-backtest.service';
import { NewsGlobalSettings, NewsGlobalSettingsSchema } from './schemas/news-global-settings.schema';
import { NewsDynamicConfigService } from './news-dynamic-config.service';
import { AutoTradeModule } from '../auto-trade/auto-trade.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    AuthModule,
    NotificationsModule,
    forwardRef(() => AutoTradeModule),
    forwardRef(() => BrokersModule),
    MongooseModule.forFeature([
      { name: EconomicNews.name, schema: EconomicNewsSchema },
      { name: NewsSyncState.name, schema: NewsSyncStateSchema },
      { name: NewsRiskSettings.name, schema: NewsRiskSettingsSchema },
      { name: NewsAuditLog.name, schema: NewsAuditLogSchema },
      { name: NewsImpact.name, schema: NewsImpactSchema },
      { name: NewsNotificationDedup.name, schema: NewsNotificationDedupSchema },
      { name: NewsHistoricalSnapshot.name, schema: NewsHistoricalSnapshotSchema },
      { name: NewsGlobalSettings.name, schema: NewsGlobalSettingsSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
    ]),
  ],
  controllers: [NewsController],
  providers: [
    FmpNewsProvider,
    TradingEconomicsNewsProvider,
    NewsConfigService,
    NewsSyncService,
    NewsSyncScheduler,
    NewsCalendarService,
    NewsRiskFilterService,
    NewsMacroBarsService,
    NewsMarketConfirmationService,
    NewsImpactService,
    NewsNotificationService,
    NewsAlertScheduler,
    NewsHistoricalService,
    NewsVolatilityService,
    NewsFomcTextService,
    NewsBacktestService,
    NewsDynamicConfigService,
  ],
  exports: [NewsRiskFilterService, NewsSyncService, NewsCalendarService, NewsConfigService, NewsImpactService],
})
export class NewsModule {}