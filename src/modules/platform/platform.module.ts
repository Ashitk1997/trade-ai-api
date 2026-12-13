import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LeaseLockService } from './lease-lock.service';
import { hasProcessRole, parseProcessRoles, ProcessRole, ProcessRoleSet } from './process-roles';

@Injectable()
export class ProcessRolesService {
  private readonly logger = new Logger(ProcessRolesService.name);
  readonly set: ProcessRoleSet;

  constructor(config: ConfigService) {
    this.set = parseProcessRoles(config.get<string>('PROCESS_ROLES'));
    if (this.set.unknown.length > 0) {
      this.logger.warn(`Ignoring unknown PROCESS_ROLES entries: ${this.set.unknown.join(', ')}`);
    }
  }

  has(role: ProcessRole): boolean {
    return hasProcessRole(this.set, role);
  }

  describe(): string[] {
    return this.set.all ? ['all'] : [...this.set.roles];
  }
}

/** Process-wide primitives shared by the multi-customer modules. */
@Global()
@Module({
  providers: [LeaseLockService, ProcessRolesService],
  exports: [LeaseLockService, ProcessRolesService],
})
export class PlatformModule {}
