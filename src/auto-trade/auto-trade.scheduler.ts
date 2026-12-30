import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AutoTradeService } from './auto-trade.service';
import { TelegramCommandService } from './telegram-command.service';

@Injectable()
export class AutoTradeScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private dailyTimer?: NodeJS.Timeout;
  private telegramTimer?: NodeJS.Timeout;

  constructor(
    private readonly autoTrade: AutoTradeService,
    private readonly telegramCommands: TelegramCommandService,
  ) {}

  onModuleInit() {
    // PROCESS_ROLES split (unset = all roles): strategy loops run in the execution worker;
    // Telegram bot polling must run in exactly one process (two pollers fight over getUpdates).
    if (processHasRole('execution-worker')) {
      void this.autoTrade.repairStaleSessions();
      void this.autoTrade.migratePdSweepFvgSessions();
      this.timer = setInterval(() => void this.autoTrade.runEnabledSessions(), 45_000);
      this.timer.unref();
      const growthFast = setInterval(() => void this.autoTrade.runCapitalGrowthSessions(), 12_000);
      growthFast.unref();
      const trailFast = setInterval(() => void this.autoTrade.runSharedTrails(), 5_000);
      trailFast.unref();
      this.dailyTimer = setInterval(() => void this.autoTrade.runDailyTelegramReports(), 60_000);
      this.dailyTimer.unref();
    }
    if (processHasRole('telegram') && this.telegramCommands.enabled()) {
      const scheduleTelegramPoll = () => {
        void this.telegramCommands.pollUpdates().finally(() => {
          this.telegramTimer = setTimeout(scheduleTelegramPoll, 1_000);
          this.telegramTimer.unref();
        });
      };
      scheduleTelegramPoll();
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.dailyTimer) clearInterval(this.dailyTimer);
    if (this.telegramTimer) clearTimeout(this.telegramTimer);
  }
}
