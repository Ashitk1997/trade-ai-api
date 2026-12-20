import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { BillingService } from '../billing/billing.service';

/** Forex strategy alerts need the `candlestick` plan feature (the same as the candlestick alerts they replaced). */
@Injectable()
export class ForexAlertAccess {
  private readonly logger = new Logger(ForexAlertAccess.name);
  private readonly cache = new Map<string, { at: number; allowed: boolean }>();

  constructor(private readonly billing: BillingService) {}

  async assertAllowed(ownerId: string): Promise<void> {
    if ((await this.check(ownerId)) !== false) return;
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PLAN_FEATURE_REQUIRED',
      feature: 'candlestick',
      message: 'Your plan does not include forex strategy alerts. Upgrade under Billing.',
    });
  }

  /** null = billing could not be read and there is no earlier answer. */
  async check(ownerId: string, maxAgeMs = 0): Promise<boolean | null> {
    const known = this.cache.get(ownerId);
    if (known && Date.now() - known.at < maxAgeMs) return known.allowed;
    try {
      const allowed = !this.billing.featureAccessEnforced() || await this.billing.hasFeature(ownerId, 'candlestick');
      this.cache.set(ownerId, { at: Date.now(), allowed });
      return allowed;
    } catch (error) {
      this.logger.warn(`Plan check failed for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
      return known?.allowed ?? null;
    }
  }
}
