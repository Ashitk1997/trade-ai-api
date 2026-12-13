import { processHasRole } from '../../modules/platform/process-roles';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AlertsService } from './alerts.service';
import { AlertOutcomeService } from './alert-outcome.service';
import { DailyReportService } from './daily-report.service';
import { fusionAgentIntervalMs, FusionAgentIntervalJob } from '../fusion-agent-scheduler.util';

@Injectable()
export class FusionAgentAlertsScheduler extends FusionAgentIntervalJob implements OnModuleInit {
  protected readonly logger = new Logger(FusionAgentAlertsScheduler.name);
  private startupTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly alerts: AlertsService,
    private readonly outcomes: AlertOutcomeService,
    private readonly dailyReport: DailyReportService,
    config: ConfigService,
  ) {
    super(config);
  }

  protected intervalMs(config: ConfigService): number {
    return fusionAgentIntervalMs(config, 'FUSION_AGENT_ALERT_EVAL_MS', 180_000);
  }

  protected async tick(): Promise<void> {
    if (this.config.get('FUSION_AGENT_AUTO_SCAN') === 'false') return;
    await this.alerts.runPipelineForAllOwners();
  }

  onModuleInit(): void {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('signal-worker')) return;
    if (this.config.get('FUSION_AGENT_RUN_ON_START') !== 'false') {
      const delaySec = Number(this.config.get('FUSION_AGENT_START_DELAY_SEC') ?? 25);
      this.startupTimer = setTimeout(() => {
        void this.alerts.runPipelineForAllOwners().catch((e) => this.logger.error((e as Error).message));
      }, delaySec * 1000);
      this.startupTimer.unref();
    }
    super.onModuleInit();
    const outcomeMs = fusionAgentIntervalMs(this.config, 'FUSION_AGENT_OUTCOME_MS', 60_000);
    setInterval(() => {
      void this.outcomes.checkOpenAlerts().catch((e) => this.logger.error((e as Error).message));
    }, outcomeMs).unref();
    if (this.config.get('FUSION_AGENT_DAILY_REPORT') === 'true') {
      const dayMs = 86_400_000;
      setInterval(() => {
        void this.dailyReport.sendYesterdayReport().catch((e) => this.logger.error((e as Error).message));
      }, dayMs).unref();
    }
  }

  onModuleDestroy(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    super.onModuleDestroy();
  }
}