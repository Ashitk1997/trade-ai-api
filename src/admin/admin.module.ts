import { Module } from '@nestjs/common';
import { AccountBanService } from './account-ban.service';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AutoTradeSession, AutoTradeSessionSchema } from '../auto-trade/auto-trade.schema';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { StrategyAssignment, StrategyAssignmentSchema } from '../strategies/strategy-assignment.schema';
import { User, UserSchema } from '../users/user.schema';
import { BillingModule } from '../billing/billing.module';
import { Subscription, SubscriptionSchema } from '../billing/subscription.schema';
import { AdminAudit, AdminAuditSchema } from './admin-audit.schema';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { OwnerAdminController } from './owner-admin.controller';
import { OwnerAdminService } from './owner-admin.service';
import { CompanyBillingModule } from '../modules/company-billing/company-billing.module';

@Module({
  imports: [
    AuthModule,
    BillingModule,
    CompanyBillingModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: AutoTradeSession.name, schema: AutoTradeSessionSchema },
      { name: StrategyAssignment.name, schema: StrategyAssignmentSchema },
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: AdminAudit.name, schema: AdminAuditSchema },
    ]),
  ],
  controllers: [AdminController, OwnerAdminController],
  providers: [AdminService, OwnerAdminService, AccountBanService],
})
export class AdminModule {}