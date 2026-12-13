import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { istCalendarDate } from '../strategies/strategy-ist-calendar.util';
import { CandlestickDailyReportService } from './candlestick-daily-report.service';
import { CandlestickStrategiesService } from './candlestick-strategies.service';
import { CandlestickStrategyConfigRecord } from './schemas/candlestick-strategy-config.schema';

@Injectable()
export class CandlestickStrategiesScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CandlestickStrategiesScheduler.name);
  private scanTimer?: NodeJS.Timeout;
  private reportTimer?: NodeJS.Timeout;
  private lastReportDay = '';

  constructor(
    private readonly strategies: CandlestickStrategiesService,
    private readonly dailyReports: CandlestickDailyReportService,
    @InjectModel(CandlestickStrategyConfigRecord.name) private readonly configs: Model<CandlestickStrategyConfigRecord>,
  ) {}

  onModuleInit() {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('signal-worker')) return;
    this.scanTimer = setInterval(() => void this.runScans(), 60_000);
    this.scanTimer.unref();
    this.reportTimer = setInterval(() => void this.runDailyReportsTick(), 60_000);
    this.reportTimer.unref();
  }

  onModuleDestroy() {
    if (this.scanTimer) clearInterval(this.scanTimer);
    if (this.reportTimer) clearInterval(this.reportTimer);
  }

  async runScans(): Promise<void> {
    try {
      await this.strategies.runAllEnabledScans();
    } catch (err) {
      this.logger.error(`Candlestick scan cron failed: ${String(err)}`);
    }
  }

  private async runDailyReportsTick(): Promise<void> {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    if (hour !== 23 || minute < 5 || minute > 6) return;
    const day = istCalendarDate(Date.now());
    if (this.lastReportDay === day) return;
    this.lastReportDay = day;
    await this.runDailyReports();
  }

  async runDailyReports(): Promise<void> {
    const rows = await this.configs.find({ enabled: true }).lean().exec();
    const byOwner = new Map<string, Array<{ strategyId: typeof rows[0]['strategyId']; telegramChatId?: string }>>();
    for (const row of rows) {
      const key = String(row.ownerId);
      const list = byOwner.get(key) ?? [];
      list.push({ strategyId: row.strategyId, telegramChatId: row.telegramChatId });
      byOwner.set(key, list);
    }
    for (const [ownerId, configs] of byOwner) {
      try {
        await this.dailyReports.sendDailyReportsForOwner(ownerId, configs);
        const combined = await this.strategies.getCombinedDailyReport(ownerId);
        const token = process.env.TELEGRAM_BOT_TOKEN;
        const chat = process.env.TELEGRAM_CHAT_ID;
        if (token && chat) {
          await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chat, text: combined.table }),
          });
        }
      } catch (err) {
        this.logger.error(`Daily report failed for ${ownerId}: ${String(err)}`);
      }
    }
  }
}