import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseEnvBool } from '../config/parse-env-bool';
import { ProcessRolesService } from '../modules/platform/platform.module';
import { BrokerAccountService } from './broker-account.service';

/**
 * Legacy terminal health monitor (no re-login). Stands down when the terminal manager
 * (`TERMINAL_MANAGER_ENABLED=true`) owns health checks, or when this process does not carry
 * the `terminal-manager` role, so terminals are never checked twice.
 */
@Injectable()
export class TerminalMonitoringService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TerminalMonitoringService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly accounts: BrokerAccountService,
    private readonly config: ConfigService,
    private readonly roles: ProcessRolesService,
  ) {}

  onModuleInit() {
    if (parseEnvBool(this.config.get<string>('TERMINAL_MANAGER_ENABLED'), false)) return;
    if (!this.roles.has('terminal-manager')) return;
    this.timer = setInterval(() => void this.checkTerminals(), 30_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async checkTerminals() {
    if (this.running) return;
    this.running = true;
    try {
      await this.accounts.monitorConnectedAccounts();
    } catch {
      this.logger.warn('Scheduled terminal monitoring pass failed.');
    } finally {
      this.running = false;
    }
  }
}
