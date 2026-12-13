import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PositionMonitorPort } from '../brokers/position-monitor.port';
import { PositionSyncService } from './position-sync.service';

@Injectable()
export class PositionAccountCoordinator implements PositionMonitorPort {
  private readonly logger = new Logger(PositionAccountCoordinator.name);

  constructor(
    private readonly sync: PositionSyncService,
    private readonly config: ConfigService,
  ) {}

  onAccountConnected(accountId: string) {
    if (this.config.get<string>('POSITION_MONITOR_ENABLED') === 'false') return;
    // Position streams live with the socket gateway (api role); a worker must not open a second stream.
    if (!processHasRole('api')) return;
    void this.sync.startMonitoringForAccount(accountId, 'broker-connect').catch((error) => {
      this.logger.warn(
        `Could not start position monitor for ${accountId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  onAccountDisconnected(accountId: string) {
    void this.sync.stopMonitoringForAccount(accountId);
  }

  onTradeActivity(ownerId: string, accountId: string, reason = 'trade-activity') {
    if (this.config.get<string>('POSITION_MONITOR_ENABLED') === 'false') return;
    // In a worker the api process's live stream reports the trade; skip the extra REST sync here.
    if (!processHasRole('api')) return;
    const id = accountId.trim();
    if (!id) return;
    void this.sync.syncForOwner(ownerId, id, reason).catch((error) => {
      this.logger.warn(
        `Post-trade sync failed for ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
}