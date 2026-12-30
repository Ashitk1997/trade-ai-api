import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AutoTradeSession, AutoTradeSessionSchema } from '../auto-trade/auto-trade.schema';
import { BillingPlanRecord, BillingPlanSchema } from '../billing/billing-plan.schema';
import { BillingPlanService } from '../billing/billing-plan.service';
import { BillingService } from '../billing/billing.service';
import { Subscription, SubscriptionSchema } from '../billing/subscription.schema';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { resolveEnvFiles } from '../config/env-files';
import { validateEnvironment } from '../config/env.validation';
import { FusionAgentLlmModule } from '../fusion-agent/llm/llm.module';
import { StrategyAccessModule } from '../access/strategy-access.module';
import { PlatformModule } from '../modules/platform/platform.module';
import { StrategyAssignment, StrategyAssignmentSchema } from '../strategies/strategy-assignment.schema';
import { User, UserSchema } from '../users/user.schema';
import { AlertAccessService } from './alerts/alert-access.service';
import { AlertEngineService } from './alerts/alert-engine.service';
import { AlertReportService } from './alerts/alert-report.service';
import { AlertSender } from './alerts/alert-sender.service';
import { BacktestDispatcher } from './backtest/backtest-dispatcher.service';
import { IndiaAccessService } from './common/india-access.service';
import { EngineService } from './engine/engine.service';
import { LiveOrdersService } from './engine/live-orders.service';
import { FusionService } from './fusion/fusion.service';
import { IndiaCoreModule } from './india-core.module';
import { IndiaWorkerService } from './india-worker.service';
import { StockEngineService } from './stocks/stock-engine.service';

/** The India trade engine as its own process (src/india-worker.ts). No HTTP and no forex module. */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment, envFilePath: resolveEnvFiles() }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.getOrThrow<string>('MONGODB_URI'),
        serverSelectionTimeoutMS: 5000,
      }),
    }),
    PlatformModule,
    StrategyAccessModule,
    IndiaCoreModule,
    FusionAgentLlmModule,
    MongooseModule.forFeature([
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: StrategyAssignment.name, schema: StrategyAssignmentSchema },
      { name: AutoTradeSession.name, schema: AutoTradeSessionSchema },
      { name: BillingPlanRecord.name, schema: BillingPlanSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  providers: [
    {
      // Only reads subscriptions. Built by hand so the API's start-up work (plan seeding, invoice
      // backfill, payment gateways) does not run a second time in this process.
      provide: BillingService,
      inject: [
        getModelToken(Subscription.name), getModelToken(BrokerAccount.name), getModelToken(StrategyAssignment.name),
        getModelToken(AutoTradeSession.name), getModelToken(BillingPlanRecord.name), getModelToken(User.name), ConfigService,
      ],
      useFactory: (
        subscriptions: Model<Subscription>, accounts: Model<BrokerAccount>, assignments: Model<StrategyAssignment>,
        sessions: Model<AutoTradeSession>, plans: Model<BillingPlanRecord>, users: Model<User>, config: ConfigService,
      ) => new BillingService(
        subscriptions, accounts, assignments, sessions, new BillingPlanService(plans, config), config, users,
      ),
    },
    IndiaAccessService,
    EngineService,
    LiveOrdersService,
    AlertAccessService,
    AlertSender,
    AlertEngineService,
    AlertReportService,
    FusionService,
    BacktestDispatcher,
    StockEngineService,
    IndiaWorkerService,
  ],
})
export class IndiaWorkerModule {}
