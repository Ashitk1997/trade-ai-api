import { processHasRole } from '../../modules/platform/process-roles';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fusionAgentIntervalMs } from '../fusion-agent-scheduler.util';
import { CalendarService } from './calendar.service';
import { NewsService } from './news.service';
import { IntelCautionService } from './intel-caution.service';

@Injectable()
export class FusionAgentNewsScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FusionAgentNewsScheduler.name);
  private newsTimer?: NodeJS.Timeout;
  private newsStartupTimer?: NodeJS.Timeout;
  private calendarAlertTimer?: NodeJS.Timeout;
  private calendarSyncTimer?: NodeJS.Timeout;
  private intelCautionTimer?: NodeJS.Timeout;

  constructor(
    private readonly news: NewsService,
    private readonly calendar: CalendarService,
    private readonly intelCaution: IntelCautionService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('signal-worker')) return;
    if (this.config.get('FUSION_AGENT_NEWS_ALERTS') !== 'false') {
      const pollMs = fusionAgentIntervalMs(this.config, 'FUSION_AGENT_NEWS_POLL_MS', 300_000);
      this.newsTimer = setInterval(() => {
        void this.runNewsPoll().catch((e) => this.logger.error(`News poll: ${(e as Error).message}`));
      }, pollMs);
      this.newsTimer.unref();

      if (this.config.get('FUSION_AGENT_NEWS_POLL_ON_START') !== 'false') {
        const delaySec = Number(this.config.get('FUSION_AGENT_NEWS_POLL_START_DELAY_SEC') ?? 45);
        this.newsStartupTimer = setTimeout(() => {
          void this.runNewsPoll().catch((e) => this.logger.error(`News poll: ${(e as Error).message}`));
        }, delaySec * 1000);
        this.newsStartupTimer.unref();
      }

      const intelTickMs = 60_000;
      this.intelCautionTimer = setInterval(() => {
        void this.intelCaution
          .broadcastTelegram()
          .catch((e) => this.logger.error(`Intel caution Telegram: ${(e as Error).message}`));
      }, intelTickMs);
      this.intelCautionTimer.unref();

      const startup = setTimeout(() => {
        void this.intelCaution
          .broadcastTelegram()
          .catch((e) => this.logger.error(`Intel caution Telegram: ${(e as Error).message}`));
      }, 90_000);
      startup.unref();

      this.logger.log(
        `Fusion news poll every ${pollMs}ms; intel caution Telegram tick ${intelTickMs}ms (per-user Fusion settings)`,
      );
    }

    if (this.config.get('FUSION_AGENT_CALENDAR_ALERTS') !== 'false') {
      const checkMs = fusionAgentIntervalMs(this.config, 'FUSION_AGENT_CALENDAR_CHECK_MS', 60_000);
      this.calendarAlertTimer = setInterval(() => {
        void this.calendar
          .checkPreAlerts()
          .catch((e) => this.logger.error(`Calendar pre-alerts: ${(e as Error).message}`));
      }, checkMs);
      this.calendarAlertTimer.unref();

      const syncMs = fusionAgentIntervalMs(this.config, 'FUSION_AGENT_CALENDAR_SYNC_MS', 3_600_000);
      this.calendarSyncTimer = setInterval(() => {
        void this.calendar
          .syncWeek(false)
          .catch((e) => this.logger.error(`Calendar sync: ${(e as Error).message}`));
      }, syncMs);
      this.calendarSyncTimer.unref();

      this.logger.log(`Fusion calendar pre-alerts every ${checkMs}ms; week sync every ${syncMs}ms`);
    }
  }

  onModuleDestroy(): void {
    if (this.newsTimer) clearInterval(this.newsTimer);
    if (this.newsStartupTimer) clearTimeout(this.newsStartupTimer);
    if (this.calendarAlertTimer) clearInterval(this.calendarAlertTimer);
    if (this.calendarSyncTimer) clearInterval(this.calendarSyncTimer);
    if (this.intelCautionTimer) clearInterval(this.intelCautionTimer);
  }

  private async runNewsPoll(): Promise<void> {
    const r = await this.news.pollAndAlert();
    if (r.ingested > 0 || r.alerted > 0) {
      this.logger.log(`News poll (scheduled): new=${r.ingested}, alerts=${r.alerted}`);
    }
  }
}