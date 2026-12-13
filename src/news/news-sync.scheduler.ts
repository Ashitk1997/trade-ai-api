import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { NewsConfigService } from './news-config.service';
import { NewsSyncService } from './news-sync.service';

@Injectable()
export class NewsSyncScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sync: NewsSyncService,
    private readonly config: NewsConfigService,
  ) {}

  onModuleInit() {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('signal-worker')) return;
    void this.sync.syncNow();
    const interval = this.config.syncIntervalMs();
    this.timer = setInterval(() => void this.sync.syncNow(), interval);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}