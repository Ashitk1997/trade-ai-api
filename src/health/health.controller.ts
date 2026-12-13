import { Controller, Get, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { ProcessRolesService } from '../modules/platform/platform.module';
import { TerminalManagerService } from '../modules/terminals/terminal-manager.service';

@Controller('health')
export class HealthController {
  constructor(
    @InjectConnection() private readonly mongo: Connection,
    @Optional() private readonly roles?: ProcessRolesService,
    @Optional() private readonly terminalManager?: TerminalManagerService,
  ) {}

  @Get()
  getHealth() {
    const mongo =
      this.mongo.readyState === 1 ? 'connected'
      : this.mongo.readyState === 2 ? 'connecting'
      : 'disconnected';
    const manager = this.terminalManager?.getState();
    return {
      status: mongo === 'connected' ? 'ok' : 'degraded',
      mongo,
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: {
        rss: Math.round(process.memoryUsage().rss / 1_048_576),
        heapUsed: Math.round(process.memoryUsage().heapUsed / 1_048_576),
      },
      roles: this.roles?.describe() ?? ['all'],
      terminalManager: manager
        ? {
            enabled: manager.enabled && manager.roleAssigned,
            autoReconnect: manager.autoReconnect,
            isLeader: manager.isLeader,
            lastPassStartedAt: manager.lastPassStartedAt ?? null,
            lastPassError: manager.lastPassError ?? null,
          }
        : null,
      timestamp: new Date().toISOString(),
    };
  }
}
