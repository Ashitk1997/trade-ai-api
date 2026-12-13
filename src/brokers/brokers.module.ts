import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { AutoTradeSession, AutoTradeSessionSchema } from '../auto-trade/auto-trade.schema';
import { TradeJournal, TradeJournalSchema } from '../auto-trade/trade-journal.schema';
import { StrategyAssignment, StrategyAssignmentSchema } from '../strategies/strategy-assignment.schema';
import { ManualProfitProtectMonitor } from './manual-profit-protect.monitor';
import { ManualProtectWatch, ManualProtectWatchSchema } from './schemas/manual-protect-watch.schema';
import { BrokerAccount, BrokerAccountSchema } from './broker-account.schema';
import { BrokerAccountService } from './broker-account.service';
import { BrokerAccountsController } from './broker-accounts.controller';
import { BrokerSearchController } from './broker-search.controller';
import { BrokerServerSearchService } from './broker-server-search.service';
import { CredentialEncryptionService } from './credential-encryption.service';
import { MT4Adapter, MT5Adapter } from './metarpc-adapter';
import { MetaRpcHttpClient } from './metarpc-http.client';
import { MetaRpcConnectionService } from './metarpc-connection.service';
import { TerminalMonitoringService } from './terminal-monitoring.service';
import { PriceHistoryCacheService } from './price-history-cache.service';
import { TerminalRequestGate } from './terminal-request-gate';
import { TerminalStreamRegistry } from './terminal-stream-registry';
import { TerminalReadCacheService } from './terminal-read-cache.service';
import { MetaRpcLiveTicksService } from './metarpc-live-ticks.service';
import { forwardRef } from '@nestjs/common';
import { AutoTradeModule } from '../auto-trade/auto-trade.module';
import { NewsModule } from '../news';
import { AccountDailyMinProfitMonitor } from './account-daily-min-profit.monitor';
import { AccountDailyMinProfitService } from './account-daily-min-profit.service';

@Module({
  imports: [
    AuthModule,
    BillingModule,
    forwardRef(() => NewsModule),
    forwardRef(() => AutoTradeModule),
    MongooseModule.forFeature([
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: AutoTradeSession.name, schema: AutoTradeSessionSchema },
      { name: StrategyAssignment.name, schema: StrategyAssignmentSchema },
      { name: TradeJournal.name, schema: TradeJournalSchema },
      { name: ManualProtectWatch.name, schema: ManualProtectWatchSchema },
    ]),
  ],
  controllers: [BrokerAccountsController, BrokerSearchController],
  providers: [
    BrokerServerSearchService,
    CredentialEncryptionService,
    TerminalRequestGate,
    {
      provide: 'META_RPC_HISTORY_GATE',
      useFactory: () =>
        new TerminalRequestGate({ minIntervalMs: 350, maxPending: 24, maxConcurrent: 1, waitTimeoutMs: 120_000 }),
    },
    TerminalReadCacheService,
    PriceHistoryCacheService,
    TerminalStreamRegistry,
    MetaRpcLiveTicksService,
    MetaRpcHttpClient,
    { provide: MT4Adapter, useFactory: (http: MetaRpcHttpClient) => new MT4Adapter(http), inject: [MetaRpcHttpClient] },
    { provide: MT5Adapter, useFactory: (http: MetaRpcHttpClient) => new MT5Adapter(http), inject: [MetaRpcHttpClient] },
    { provide: 'MT4_META_RPC_ADAPTER', useExisting: MT4Adapter },
    { provide: 'MT5_META_RPC_ADAPTER', useExisting: MT5Adapter },
    {
      provide: MetaRpcConnectionService,
      useFactory: (
        mt4: MT4Adapter,
        mt5: MT5Adapter,
        cache: PriceHistoryCacheService,
        liveTicks: MetaRpcLiveTicksService,
        readCache: TerminalReadCacheService,
      ) => new MetaRpcConnectionService(mt4, mt5, cache, liveTicks, readCache),
      inject: [MT4Adapter, MT5Adapter, PriceHistoryCacheService, MetaRpcLiveTicksService, TerminalReadCacheService],
    },
    BrokerAccountService,
    TerminalMonitoringService,
    ManualProfitProtectMonitor,
    AccountDailyMinProfitService,
    AccountDailyMinProfitMonitor,
  ],
  exports: [
    BrokerAccountService,
    MetaRpcConnectionService,
    MetaRpcLiveTicksService,
    TerminalStreamRegistry,
    CredentialEncryptionService,
    AccountDailyMinProfitService,
  ],
})
export class BrokersModule {}