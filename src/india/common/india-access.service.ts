import { Injectable, Logger } from '@nestjs/common';
import { BillingService } from '../../billing/billing.service';

/** Does the customer's paid plan or add-on include India auto trade? The owner always has it. */
@Injectable()
export class IndiaAccessService {
  private readonly logger = new Logger(IndiaAccessService.name);
  private readonly cache = new Map<string, { at: number; allowed: boolean }>();

  constructor(private readonly billing: BillingService) {}

  /** null = billing could not be read and there is no earlier answer. */
  async check(ownerId: string, maxAgeMs = 0): Promise<boolean | null> {
    const known = this.cache.get(ownerId);
    if (known && Date.now() - known.at < maxAgeMs) return known.allowed;
    try {
      const allowed = await this.billing.hasPaidFeature(ownerId, 'india_auto_trade');
      this.cache.set(ownerId, { at: Date.now(), allowed });
      return allowed;
    } catch (error) {
      this.logger.warn(`Plan check failed for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
      return known?.allowed ?? null;
    }
  }
}
