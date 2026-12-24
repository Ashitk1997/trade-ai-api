import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BillingPlanRecord } from './billing-plan.schema';
import { DEFAULT_BILLING_PLANS, INDIA_ADDON_ID, INDIA_FUSION_LINE, INDIA_PLAN_ID } from './billing-plans.defaults';
import { isPlanFeature, PLAN_ID_PATTERN, type PlanKind } from './plan-features';
import type { PlanId } from './subscription.schema';

export type BillingPlan = {
  id: PlanId;
  kind: PlanKind;
  name: string;
  priceMonthlyInr: number;
  mt5Accounts: number;
  strategies: number;
  periodType: 'market_days' | 'calendar_month';
  marketDaysInPeriod: number;
  features: string[];
  /** Feature keys granted; null = every feature (a plan stored before feature access existed). */
  featureAccess: string[] | null;
  highlighted?: boolean;
  active: boolean;
  sortOrder: number;
  /** Given to new customers automatically; not sold on the Billing page. */
  defaultForNewCustomers: boolean;
};

export type BillingPlanPatch = Partial<
  Pick<
    BillingPlanRecord,
    | 'name'
    | 'priceMonthlyInr'
    | 'mt5Accounts'
    | 'strategies'
    | 'features'
    | 'featureAccess'
    | 'highlighted'
    | 'sortOrder'
    | 'active'
    | 'periodType'
    | 'marketDaysInPeriod'
    | 'defaultForNewCustomers'
  >
>;

type PlanRow = {
  planId: PlanId;
  kind?: PlanKind;
  name: string;
  priceMonthlyInr: number;
  mt5Accounts: number;
  strategies: number;
  features?: string[];
  featureAccess?: string[] | null;
  highlighted?: boolean;
  active?: boolean;
  sortOrder?: number;
  periodType?: 'market_days' | 'calendar_month';
  marketDaysInPeriod?: number;
  defaultForNewCustomers?: boolean;
};

/** Plans a customer may buy: visible, and not the automatic signup plan. */
const PURCHASABLE = { active: { $ne: false }, defaultForNewCustomers: { $ne: true } };

@Injectable()
export class BillingPlanService implements OnModuleInit {
  private readonly logger = new Logger(BillingPlanService.name);

  constructor(
    @InjectModel(BillingPlanRecord.name) private readonly plans: Model<BillingPlanRecord>,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit() {
    try {
      await this.migrateUsdPricesToInr();
      await this.upsertCatalogPlans();
    } catch (error) {
      this.logger.warn(
        `Billing plan seed failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Adds catalog plans that are missing, and fills `kind` / `featureAccess` on rows stored before those
   * fields existed. Never overwrites a price, limit or text the owner changed. (Before, every start reset
   * the plans to the defaults.) `npm run seed:billing-plans` still force-resets the three original plans.
   */
  async upsertCatalogPlans() {
    for (const seed of DEFAULT_BILLING_PLANS) {
      await this.plans.updateOne(
        { planId: seed.planId },
        {
          $setOnInsert: {
            planId: seed.planId,
            kind: seed.kind,
            name: seed.name,
            priceMonthlyInr: seed.priceMonthlyInr,
            mt5Accounts: seed.mt5Accounts,
            strategies: seed.strategies,
            features: seed.features,
            featureAccess: seed.featureAccess,
            highlighted: Boolean(seed.highlighted),
            sortOrder: seed.sortOrder,
            active: seed.active,
            periodType: seed.periodType,
            marketDaysInPeriod: seed.marketDaysInPeriod,
          },
        },
        { upsert: true },
      );
      await this.plans.updateOne({ planId: seed.planId, kind: { $exists: false } }, { $set: { kind: seed.kind } });
      await this.plans.updateOne(
        { planId: seed.planId, featureAccess: { $exists: false } },
        { $set: { featureAccess: seed.featureAccess } },
      );
    }
    // India Fusion AI came after the India plan and add-on were stored: added to them once.
    for (const planId of [INDIA_PLAN_ID, INDIA_ADDON_ID]) {
      await this.plans.updateOne(
        { planId, seededFeatures: { $ne: 'india_fusion' }, featureAccess: { $type: 'array' } },
        { $addToSet: { featureAccess: 'india_fusion', features: INDIA_FUSION_LINE, seededFeatures: 'india_fusion' } },
      );
    }
  }

  /**
   * Plans used to be priced in USD and converted at MANUAL_PAYMENT_USD_INR when charged. Converts each
   * stored USD price once, at that same rate, so customers keep paying what they paid before; then drops
   * the USD field. Rows that already have an INR price are left alone.
   */
  async migrateUsdPricesToInr() {
    const raw = Number(this.config.get<string>('MANUAL_PAYMENT_USD_INR') ?? '84');
    const rate = Number.isFinite(raw) && raw > 0 ? raw : 84;
    const result = await this.plans.collection.updateMany(
      { priceMonthlyInr: { $exists: false }, priceMonthlyUsd: { $exists: true } },
      [
        { $set: { priceMonthlyInr: { $round: [{ $multiply: [{ $ifNull: ['$priceMonthlyUsd', 0] }, rate] }, 0] } } },
        { $unset: 'priceMonthlyUsd' },
      ],
    );
    if (result.modifiedCount > 0) {
      this.logger.log(`Converted ${result.modifiedCount} plan price(s) from USD to INR at ₹${rate}/USD.`);
    }
    // Any row left with both fields (written by an old process) keeps its INR price.
    await this.plans.collection.updateMany({ priceMonthlyUsd: { $exists: true } }, { $unset: { priceMonthlyUsd: '' } });
  }

  /** @deprecated use upsertCatalogPlans */
  async seedDefaults() {
    return this.upsertCatalogPlans();
  }

  /** Plans customers can buy (active, kind "plan"). Add-ons are listed separately. */
  async listPlans(): Promise<BillingPlan[]> {
    const rows = await this.plans
      .find({ ...PURCHASABLE, kind: { $ne: 'addon' } })
      .sort({ sortOrder: 1, planId: 1 })
      .lean()
      .exec();
    if (rows.length === 0) {
      await this.seedDefaults();
      const again = await this.plans
        .find({ ...PURCHASABLE, kind: { $ne: 'addon' } })
        .sort({ sortOrder: 1, planId: 1 })
        .lean()
        .exec();
      return again.map((row) => this.toDto(row));
    }
    return rows.map((row) => this.toDto(row));
  }

  /** Add-ons customers can buy (active, kind "addon"). */
  async listAddons(): Promise<BillingPlan[]> {
    const rows = await this.plans.find({ active: { $ne: false }, kind: 'addon' }).sort({ sortOrder: 1, planId: 1 }).lean().exec();
    return rows.map((row) => this.toDto(row));
  }

  /** The plan new customers get automatically, or null (then they get the Starter trial). */
  async getSignupPlan(): Promise<BillingPlan | null> {
    const row = await this.plans.findOne({ defaultForNewCustomers: true, kind: { $ne: 'addon' } }).lean().exec();
    return row ? this.toDto(row) : null;
  }

  /** Every plan and add-on, including hidden ones (owner panel). */
  async listAll(): Promise<BillingPlan[]> {
    const rows = await this.plans.find({}).sort({ kind: 1, sortOrder: 1, planId: 1 }).lean().exec();
    return rows.map((row) => this.toDto(row));
  }

  /** Feature lists of several plans/add-ons at once, including hidden ones. */
  async featureMap(planIds: string[]): Promise<Map<string, BillingPlan>> {
    const rows = await this.plans.find({ planId: { $in: [...new Set(planIds)] } }).lean().exec();
    return new Map(rows.map((row) => [row.planId, this.toDto(row)]));
  }

  async createPlan(input: BillingPlanPatch & { planId: string; kind: PlanKind; name: string }): Promise<BillingPlan> {
    const planId = input.planId.trim().toLowerCase();
    if (!PLAN_ID_PATTERN.test(planId)) {
      throw new BadRequestException('planId: 2–32 lowercase letters, digits, "-" or "_".');
    }
    this.assertFeatureAccess(input.featureAccess);
    if (input.defaultForNewCustomers && input.kind === 'addon') {
      throw new BadRequestException('Only a plan can be the default for new customers.');
    }
    try {
      if (input.defaultForNewCustomers) await this.clearSignupDefault();
      const row = await this.plans.create({
        planId,
        kind: input.kind,
        name: input.name.trim(),
        priceMonthlyInr: input.priceMonthlyInr ?? 0,
        mt5Accounts: input.mt5Accounts ?? (input.kind === 'addon' ? 0 : 1),
        strategies: input.strategies ?? 0,
        features: input.features ?? [],
        featureAccess: input.featureAccess ?? [],
        highlighted: Boolean(input.highlighted),
        sortOrder: input.sortOrder ?? 50,
        // A new plan starts hidden so it can be checked before customers see it.
        active: input.active ?? false,
        periodType: input.kind === 'addon' ? 'calendar_month' : (input.periodType ?? 'calendar_month'),
        marketDaysInPeriod: input.marketDaysInPeriod ?? 0,
        defaultForNewCustomers: Boolean(input.defaultForNewCustomers),
      });
      return this.toDto(row.toObject());
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) throw new ConflictException(`Plan ${planId} already exists.`);
      throw error;
    }
  }

  async updatePlan(planId: PlanId, patch: BillingPlanPatch): Promise<BillingPlan> {
    this.assertFeatureAccess(patch.featureAccess);
    const current = await this.plans.findOne({ planId }).lean().exec();
    if (!current) throw new NotFoundException(`Unknown billing plan: ${planId}`);
    if (current.kind === 'addon' && patch.periodType && patch.periodType !== 'calendar_month') {
      throw new BadRequestException('An add-on is sold per calendar month.');
    }
    if (patch.defaultForNewCustomers) {
      if (current.kind === 'addon') throw new BadRequestException('Only a plan can be the default for new customers.');
      await this.clearSignupDefault(planId);
    }
    const updated = await this.plans
      .findOneAndUpdate({ planId }, { $set: patch }, { returnDocument: 'after' })
      .lean()
      .exec();
    if (!updated) {
      throw new NotFoundException(`Unknown billing plan: ${planId}`);
    }
    return this.toDto(updated);
  }

  /**
   * A plan by id. By default only active ones (for buying). `includeInactive` is for reading the plan
   * a customer already has: hiding a plan must not break customers who are on it.
   */
  async getPlan(planId: PlanId, options: { includeInactive?: boolean } = {}): Promise<BillingPlan> {
    const filter = options.includeInactive ? { planId } : { planId, ...PURCHASABLE };
    let row = await this.plans.findOne(filter).lean().exec();
    if (!row) {
      await this.seedDefaults();
      row = await this.plans.findOne(filter).lean().exec();
    }
    if (!row) {
      throw new NotFoundException(`Unknown billing plan: ${planId}`);
    }
    return this.toDto(row);
  }

  /** Only one plan can be the signup default. */
  private async clearSignupDefault(exceptPlanId?: string) {
    await this.plans.updateMany(
      { defaultForNewCustomers: true, ...(exceptPlanId ? { planId: { $ne: exceptPlanId } } : {}) },
      { $set: { defaultForNewCustomers: false } },
    );
  }

  private assertFeatureAccess(featureAccess: unknown) {
    if (featureAccess === undefined) return;
    if (!Array.isArray(featureAccess) || featureAccess.some((f) => typeof f !== 'string' || !isPlanFeature(f))) {
      throw new BadRequestException('featureAccess contains an unknown feature.');
    }
  }

  private toDto(row: PlanRow): BillingPlan {
    return {
      id: row.planId,
      kind: row.kind ?? 'plan',
      name: row.name,
      priceMonthlyInr: row.priceMonthlyInr,
      mt5Accounts: row.mt5Accounts,
      strategies: row.strategies,
      periodType: row.periodType ?? 'calendar_month',
      marketDaysInPeriod: row.marketDaysInPeriod ?? 0,
      features: row.features ?? [],
      featureAccess: Array.isArray(row.featureAccess) ? row.featureAccess : null,
      highlighted: row.highlighted,
      active: row.active !== false,
      sortOrder: row.sortOrder ?? 0,
      defaultForNewCustomers: row.defaultForNewCustomers === true,
    };
  }
}
