import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { INDIA_ADDON_ID, INDIA_PLAN_ID } from '../../billing/billing-plans.defaults';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { BillingService } from '../../billing/billing.service';
import { isIndiaOpen } from './india-open';

/** A plan or add-on with India auto trade that a customer can buy now. */
export interface IndiaOffer { id: string; name: string; priceMonthlyInr: number; features: string[] }

/** Does the customer's paid plan or add-on include India auto trade? The owner always has it. */
@Injectable()
export class IndiaAccessService {
  private readonly logger = new Logger(IndiaAccessService.name);
  private readonly cache = new Map<string, { at: number; allowed: boolean }>();

  private readonly ownerCache = new Map<string, { at: number; owner: boolean }>();

  private readonly fusionCache = new Map<string, { at: number; allowed: boolean }>();

  constructor(
    private readonly billing: BillingService, private readonly config: ConfigService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  /**
   * INDIA_LIVE: off (default) = paper only; owner = live orders only for the owner (super_admin); all = also for
   * customers whose plan includes India auto trade. Anything else counts as off.
   */
  liveMode(): 'off' | 'owner' | 'all' {
    const value = this.config.get<string>('INDIA_LIVE')?.trim().toLowerCase();
    return value === 'owner' || value === 'all' ? value : 'off';
  }

  /** May this user place live orders now? Owner status is cached for `maxAgeMs`. */
  async liveAllowed(ownerId: string, maxAgeMs = 0): Promise<boolean> {
    const mode = this.liveMode();
    if (mode === 'off') return false;
    const known = this.ownerCache.get(ownerId);
    let owner = known && Date.now() - known.at < maxAgeMs ? known.owner : undefined;
    if (owner === undefined) {
      owner = await this.billing.isOwnerAccount(ownerId).catch(() => known?.owner ?? false);
      this.ownerCache.set(ownerId, { at: Date.now(), owner });
    }
    if (owner) return true;
    return mode === 'all' && (await this.check(ownerId, maxAgeMs)) === true;
  }

  /**
   * May this user use India Fusion AI? Never while the owner has it switched off for them. Else platform staff always; customers once India is open to them (INDIA_ACCESS=all) and
   * their paid plan or add-on includes it (never a free trial). The answer is cached for `maxAgeMs`.
   */
  async fusionAllowed(ownerId: string, staff: boolean, maxAgeMs = 0): Promise<boolean> {
    if (this.rules && !(await this.rules.allows(ownerId, 'INDIA', 'FUSION_AI'))) return false;
    if (staff) return true;
    if (!isIndiaOpen(this.config)) return false;
    const known = this.fusionCache.get(ownerId);
    if (known && Date.now() - known.at < maxAgeMs) return known.allowed;
    try {
      const allowed = await this.billing.hasPaidFeature(ownerId, 'india_fusion');
      this.fusionCache.set(ownerId, { at: Date.now(), allowed });
      return allowed;
    } catch (error) {
      this.logger.warn(`India Fusion plan check failed for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
      return known?.allowed ?? false;
    }
  }

  /** Throws when the plan has no India auto trade. */
  async assertAllowed(ownerId: string): Promise<void> {
    if ((await this.check(ownerId)) !== false) return;
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PLAN_FEATURE_REQUIRED',
      feature: 'india_auto_trade',
      message: 'Your plan does not include India auto trade. Buy the India plan or add-on under Billing.',
    });
  }

  /**
   * What the customer can buy: the India plan, and the add-on on top of a paid plan. Missing while the owner has not
   * priced or activated it. `hasPaidPlan`: a forex plan is running, so the add-on is the right choice.
   */
  async offer(ownerId: string): Promise<{ plan?: IndiaOffer; addon?: IndiaOffer; hasPaidPlan: boolean }> {
    try {
      const [plans, addons, subscription] = await Promise.all([
        this.billing.listPlans(), this.billing.listAddons(), this.billing.getSubscription(ownerId),
      ]);
      const pick = (rows: typeof plans, id: string): IndiaOffer | undefined => {
        const row = rows.find((one) => one.id === id && one.priceMonthlyInr > 0);
        return row && { id: row.id, name: row.name, priceMonthlyInr: row.priceMonthlyInr, features: row.features ?? [] };
      };
      return { plan: pick(plans, INDIA_PLAN_ID), addon: pick(addons, INDIA_ADDON_ID), hasPaidPlan: subscription.planActive };
    } catch (error) {
      this.logger.warn(`Offer failed for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
      return { hasPaidPlan: false };
    }
  }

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
