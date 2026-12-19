import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { BillingService } from '../../billing/billing.service';

/** India strategy alerts need the paid `india_candlestick` feature; a trial does not count. The owner always has it. */
@Injectable()
export class AlertAccessService {
  private readonly logger = new Logger(AlertAccessService.name);
  private readonly cache = new Map<string, { at: number; allowed: boolean }>();

  constructor(private readonly billing: BillingService) {}

  async assertAllowed(ownerId: string): Promise<void> {
    if ((await this.check(ownerId)) !== false) return;
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PLAN_FEATURE_REQUIRED',
      feature: 'india_candlestick',
      message: 'Your plan does not include India strategy alerts. Upgrade under Billing.',
    });
  }

  /** null = billing could not be read and there is no earlier answer. */
  async check(ownerId: string, maxAgeMs = 0): Promise<boolean | null> {
    const known = this.cache.get(ownerId);
    if (known && Date.now() - known.at < maxAgeMs) return known.allowed;
    try {
      const allowed = await this.billing.hasPaidFeature(ownerId, 'india_candlestick');
      this.cache.set(ownerId, { at: Date.now(), allowed });
      return allowed;
    } catch (error) {
      this.logger.warn(`Plan check failed for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
      return known?.allowed ?? null;
    }
  }
}
