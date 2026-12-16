import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { IndiaAccessService } from './common/india-access.service';
import { AccountsService } from './engine/accounts.service';
import { TradingController } from './engine/trading.controller';
import { TradingService } from './engine/trading.service';
import { IndiaCoreModule } from './india-core.module';

/** HTTP side (/india/*). It never trades: the engine runs only in the India worker process. */
@Module({
  imports: [AuthModule, BillingModule, IndiaCoreModule],
  controllers: [TradingController],
  providers: [AccountsService, TradingService, IndiaAccessService],
})
export class IndiaModule {}
