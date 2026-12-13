import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminAudit, AdminAuditSchema } from '../../admin/admin-audit.schema';
import { AuthModule } from '../../auth/auth.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { User, UserSchema } from '../../users/user.schema';
import { TerminalsModule } from '../terminals/terminals.module';
import { CompanyBillingController } from './company-billing.controller';
import {
  BillingLedgerEntry,
  BillingLedgerEntrySchema,
  CompanyWallet,
  CompanyWalletSchema,
  MrpcRecharge,
  MrpcRechargeSchema,
  UsageReconciliation,
  UsageReconciliationSchema,
} from './company-billing.schemas';
import { CompanyBillingService } from './company-billing.service';

@Module({
  imports: [
    AuthModule,
    NotificationsModule,
    TerminalsModule,
    MongooseModule.forFeature([
      { name: CompanyWallet.name, schema: CompanyWalletSchema },
      { name: MrpcRecharge.name, schema: MrpcRechargeSchema },
      { name: BillingLedgerEntry.name, schema: BillingLedgerEntrySchema },
      { name: UsageReconciliation.name, schema: UsageReconciliationSchema },
      { name: User.name, schema: UserSchema },
      { name: AdminAudit.name, schema: AdminAuditSchema },
    ]),
  ],
  controllers: [CompanyBillingController],
  providers: [CompanyBillingService],
  exports: [CompanyBillingService],
})
export class CompanyBillingModule {}
