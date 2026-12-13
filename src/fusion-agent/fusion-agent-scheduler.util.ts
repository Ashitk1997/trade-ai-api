import { processHasRole } from '../modules/platform/process-roles';
import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export function fusionAgentIntervalMs(
  config: ConfigService,
  key: string,
  fallbackMs: number,
): number {
  const raw = config.get<string>(key);
  if (raw == null || raw === '') return fallbackMs;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 10_000 ? n : fallbackMs;
}

export abstract class FusionAgentIntervalJob implements OnModuleInit, OnModuleDestroy {
  protected abstract readonly logger: Logger;
  protected timer?: NodeJS.Timeout;

  protected abstract intervalMs(config: ConfigService): number;
  protected abstract tick(): Promise<void>;

  constructor(protected readonly config: ConfigService) {}

  onModuleInit(): void {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('signal-worker')) return;
    const ms = this.intervalMs(this.config);
    this.timer = setInterval(() => {
      void this.tick().catch((e) => this.logger.error((e as Error).message));
    }, ms);
    this.timer.unref();
    void this.tick().catch((e) => this.logger.error((e as Error).message));
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}