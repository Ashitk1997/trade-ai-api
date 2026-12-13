import { Controller, Get, Header } from '@nestjs/common';
import { BillingService, type BillingPlan } from './billing.service';
import { PLAN_FEATURES } from './plan-features';

/** What the public website may show about a plan: no internal flags. */
function publicPlan(plan: BillingPlan) {
  return {
    id: plan.id,
    kind: plan.kind,
    name: plan.name,
    priceMonthlyInr: plan.priceMonthlyInr,
    mt5Accounts: plan.mt5Accounts,
    strategies: plan.strategies,
    periodType: plan.periodType,
    marketDaysInPeriod: plan.marketDaysInPeriod,
    features: plan.features,
    featureAccess: plan.featureAccess,
    highlighted: Boolean(plan.highlighted),
  };
}

/** Public pricing for the marketing website (no sign-in). Only plans and add-ons customers can buy. */
@Controller('billing/public')
export class PublicBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('catalog')
  @Header('Cache-Control', 'public, max-age=60')
  async catalog() {
    const [plans, addons] = await Promise.all([this.billing.listPlans(), this.billing.listAddons()]);
    return {
      plans: plans.filter((p) => p.priceMonthlyInr > 0).map(publicPlan),
      addons: addons.filter((a) => a.priceMonthlyInr > 0).map(publicPlan),
      features: PLAN_FEATURES,
    };
  }
}
