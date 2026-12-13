import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BrokerAccount, BrokerAccountDocument } from './broker-account.schema';
import { AccountDailyMinProfitService } from './account-daily-min-profit.service';

@Injectable()
export class AccountDailyMinProfitMonitor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccountDailyMinProfitMonitor.name);
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(
    private readonly limits: AccountDailyMinProfitService,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
  ) {}

  onModuleInit() {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('position-worker')) return;
    this.timer = setInterval(() => void this.tick(), 3_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rows = await this.accounts
        .find({ platform: 'MT5', dailyMinProfitUsd: { $gt: 0 } })
        .limit(200)
        .exec();
      for (const row of rows) {
        try {
          await this.limits.evaluateAccount(row as BrokerAccountDocument);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          this.logger.warn(`Account daily min-profit tick ${row.id}: ${msg.slice(0, 120)}`);
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}