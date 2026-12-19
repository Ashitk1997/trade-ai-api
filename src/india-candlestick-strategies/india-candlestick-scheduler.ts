import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { IndiaCandlestickStrategiesService } from './india-candlestick-strategies.service';

@Injectable()
export class IndiaCandlestickScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IndiaCandlestickScheduler.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly strategies: IndiaCandlestickStrategiesService) {}

  onModuleInit() {
    // Replaced by India Index Strategies (src/india/alerts), which uses the India auto-trade strategies and runs in the
    // India worker. Kept off so nobody gets the same setup twice; the old configs stay in the database.
    if (process.env.INDIA_CANDLESTICK_LEGACY_SCAN !== 'true') return;
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('signal-worker')) return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    try {
      await this.strategies.runAllEnabledScans();
    } catch (err) {
      this.logger.error(`India candlestick scan failed: ${String(err)}`);
    }
  }
}