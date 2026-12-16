import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AutoTradeSession } from '../auto-trade/auto-trade.schema';
import { User } from '../users/user.schema';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { StrategyAssignment } from '../strategies/strategy-assignment.schema';
import { BillingPlanService, type BillingPlan } from './billing-plan.service';
import { InvoiceService } from './invoice.service';
import {
  FREE_TRIAL_MARKET_DAYS,
  FREE_TRIAL_MT5,
  FREE_TRIAL_STRATEGIES,
  FREE_TRIAL_TELEGRAM_ADDON_DAYS,
  TELEGRAM_ADDON_ID,
} from './billing-plans.defaults';
import {
  addonCurrentEnd,
  addonEndAfterPurchase,
  addonPauseChange,
  effectiveFeatures,
  extendAddonEnd,
  isAddonActive,
  isAddonPaused,
  PLAN_FEATURES,
  type PlanFeature,
} from './plan-features';
import { parseEnvBool } from '../config/parse-env-bool';
import { isIndiaOpen } from '../india/common/india-open';
import {
  isStarterMarketTrialActive,
  trialMarketDaysRemaining,
  trialMarketDaysUsed,
} from './billing-trial.util';
import { PlanId, Subscription, SubscriptionAddon, SubscriptionStatus } from './subscription.schema';
import { AutomationEntitlement, evaluateAutomationEntitlement } from './subscription-entitlement.util';

export type { BillingPlan } from './billing-plan.service';

/**
 * A paid plan is running: status active and, for market-open-day plans, days still left.
 * The free trial and the signup plan are 'trialing', so they do not count.
 */
export function isPaidPlanActive(status: string, trial: { active: boolean; marketOpenDaysOnly?: boolean }): boolean {
  if (status !== 'active') return false;
  return !(trial.marketOpenDaysOnly && !trial.active);
}

/** Shown as the owner's limits (no real cap is applied). */
export const OWNER_UNLIMITED = 9999;

@Injectable()
export class BillingService {
  constructor(
    @InjectModel(Subscription.name) private readonly subscriptions: Model<Subscription>,
    @InjectModel(BrokerAccount.name) private readonly brokerAccounts: Model<BrokerAccount>,
    @InjectModel(StrategyAssignment.name) private readonly assignments: Model<StrategyAssignment>,
    @InjectModel(AutoTradeSession.name) private readonly autoSessions: Model<AutoTradeSession>,
    private readonly billingPlans: BillingPlanService,
    // Global ConfigModule; tests that build the service by hand may leave it out.
    private readonly config?: ConfigService,
    // Registered in BillingModule; tests that build the service by hand may leave it out.
    @InjectModel(User.name) private readonly users?: Model<User>,
    // Registered in BillingModule; tests that build the service by hand may leave it out.
    private readonly invoices?: InvoiceService,
  ) {}

  private readonly ownerCache = new Map<string, { expires: number; owner: boolean }>();

  /**
   * The platform owner (role super_admin) is never limited by plans, trials, add-ons or expiry.
   * Cached for a minute; a lookup failure counts as "not owner" (normal customer rules apply).
   */
  async isOwnerAccount(userId: string): Promise<boolean> {
    if (!this.users || !Types.ObjectId.isValid(userId)) return false;
    const hit = this.ownerCache.get(userId);
    if (hit && hit.expires > Date.now()) return hit.owner;
    let owner = false;
    try {
      const row = await this.users.findById(userId).select('role').lean().exec();
      owner = row?.role === 'super_admin';
    } catch {
      owner = false;
    }
    this.ownerCache.set(userId, { expires: Date.now() + 60_000, owner });
    return owner;
  }

  /** PLAN_FEATURE_ACCESS=true: plans decide which features a customer may use. Off = everything, as before. */
  featureAccessEnforced(): boolean {
    const raw = this.config?.get<string>('PLAN_FEATURE_ACCESS') ?? process.env.PLAN_FEATURE_ACCESS;
    return parseEnvBool(raw, false);
  }

  listPlans(): Promise<BillingPlan[]> {
    return this.billingPlans.listPlans();
  }

  getPlan(planId: PlanId): Promise<BillingPlan> {
    return this.billingPlans.getPlan(planId);
  }

  listAddons(): Promise<BillingPlan[]> {
    return this.billingPlans.listAddons();
  }

  /** New automated entries only (never closes, never blocks SL/TP or manual actions). */
  async automationEntitlement(userId: string): Promise<AutomationEntitlement> {
    if (await this.isOwnerAccount(userId)) return { allowed: true };
    return evaluateAutomationEntitlement(await this.getSubscription(userId));
  }

  async getSubscription(userId: string) {
    const oid = new Types.ObjectId(userId);
    let row = await this.subscriptions.findOne({ userId: oid }).lean().exec();
    if (!row) {
      const trialStart = new Date();
      const signupPlan = await this.billingPlans.getSignupPlan();
      if (signupPlan) {
        row = (await this.subscriptions.create(this.signupSubscription(oid, signupPlan, trialStart))).toObject();
        await this.issueSignupInvoice(userId, signupPlan, row);
      }
      row = row ?? (
        await this.subscriptions.create({
          userId: oid,
          planId: 'starter',
          status: 'trialing' as SubscriptionStatus,
          trialStartedAt: trialStart,
          trialMarketDaysTotal: FREE_TRIAL_MARKET_DAYS,
          mt5AccountLimit: FREE_TRIAL_MT5,
          activeStrategyLimit: FREE_TRIAL_STRATEGIES,
          // Free trial includes Telegram auto-trade, for one day only.
          addons: [{
            planId: TELEGRAM_ADDON_ID,
            currentPeriodEnd: new Date(trialStart.getTime() + FREE_TRIAL_TELEGRAM_ADDON_DAYS * 86_400_000),
            source: 'trial',
            grantedAt: trialStart,
          }],
        })
      ).toObject();
    }
    const storedAddons = (row.addons ?? []) as SubscriptionAddon[];
    const plans = await this.billingPlans.featureMap([row.planId, ...storedAddons.map((a) => a.planId)]);
    const plan = plans.get(row.planId) ?? (await this.billingPlans.getPlan(row.planId, { includeInactive: true }));
    const marketDays = isMarketDayPlan(plan);
    const synced = await this.syncSubscriptionPeriod(userId, row, plan);
    const trial = this.buildMarketPeriodSnapshot(synced, marketDays);
    const now = new Date();
    const planActive = isPaidPlanActive(synced.status, trial);
    const addons = await this.syncAddonPauses(oid, storedAddons, planActive, now, synced.currentPeriodEnd);
    const addonViews = addons.map((a) => ({
      planId: a.planId,
      name: plans.get(a.planId)?.name ?? a.planId,
      currentPeriodEnd: a.currentPeriodEnd,
      source: a.source,
      active: isAddonActive(a, now),
      /** Bought add-on waiting for a paid plan; pausedDaysLeft is given back when one is active. */
      paused: isAddonPaused(a),
      pausedDaysLeft: isAddonPaused(a) ? Math.round((a.pausedRemainingMs! / 86_400_000) * 10) / 10 : undefined,
    }));
    const addonGrants = addons.map((a) => ({ ...a, features: plans.get(a.planId)?.featureAccess ?? [] }));
    const features = effectiveFeatures({ planFeatures: plan.featureAccess, addons: addonGrants, now });
    const paidFeatures = effectiveFeatures({ planFeatures: planActive ? plan.featureAccess : [], addons: addonGrants, now });
    // Owner: every feature, no limits. The stored subscription row is left as it is.
    const owner = await this.isOwnerAccount(userId);
    return {
      planId: synced.planId,
      status: synced.status,
      currentPeriodEnd: synced.currentPeriodEnd,
      owner,
      limits: owner
        ? { mt5Accounts: OWNER_UNLIMITED, strategies: OWNER_UNLIMITED }
        : {
            mt5Accounts: synced.mt5AccountLimit || plan.mt5Accounts,
            strategies: synced.activeStrategyLimit || plan.strategies,
          },
      plan,
      trial,
      /** A paid plan is running (not the free trial / signup plan). Add-ons can be bought only then. */
      planActive: owner || planActive,
      addons: addonViews,
      /** What the customer may use. Every feature when featureAccessEnforced is false, or for the owner. */
      features: owner ? PLAN_FEATURES.map((f) => f.key) : features,
      /** Only what a running paid plan or a running add-on grants: not the free trial, not an ended plan. */
      paidFeatures: owner ? PLAN_FEATURES.map((f) => f.key) : paidFeatures,
      featureAccessEnforced: this.featureAccessEnforced(),
      /** Apps show the India auto trade menu to customers only when this is true. Admins always see it. */
      indiaOpen: isIndiaOpen(this.config),
    };
  }

  /**
   * Bought add-ons pause while no paid plan is active and resume (with the time that was left) once one is.
   * Owner-granted and free-trial add-ons are never paused.
   */
  private async syncAddonPauses(
    userId: Types.ObjectId,
    addons: SubscriptionAddon[],
    planActive: boolean,
    now: Date,
    planPeriodEnd?: Date,
  ): Promise<SubscriptionAddon[]> {
    const planEndedAt = planPeriodEnd ? new Date(planPeriodEnd) : null;
    const out: SubscriptionAddon[] = [];
    for (const addon of addons) {
      const change = addonPauseChange(addon, planActive, now, planEndedAt);
      if (!change) {
        out.push(addon);
        continue;
      }
      if ('pause' in change) {
        await this.subscriptions.updateOne(
          { userId, addons: { $elemMatch: { planId: addon.planId, source: 'payment', pausedRemainingMs: { $in: [null, 0] } } } },
          {
            $set: {
              'addons.$.currentPeriodEnd': change.pause.at,
              'addons.$.pausedAt': change.pause.at,
              'addons.$.pausedRemainingMs': change.pause.remainingMs,
            },
          },
        );
        out.push({ ...addon, currentPeriodEnd: change.pause.at, pausedAt: change.pause.at, pausedRemainingMs: change.pause.remainingMs });
      } else {
        await this.subscriptions.updateOne(
          { userId, addons: { $elemMatch: { planId: addon.planId, pausedRemainingMs: { $gt: 0 } } } },
          {
            $set: { 'addons.$.currentPeriodEnd': change.resume.end },
            $unset: { 'addons.$.pausedAt': '', 'addons.$.pausedRemainingMs': '' },
          },
        );
        out.push({ ...addon, currentPeriodEnd: change.resume.end, pausedAt: undefined, pausedRemainingMs: undefined });
      }
    }
    return out;
  }

  /** Buying an add-on needs an active paid plan (the free trial does not count). */
  async assertCanBuyAddon(userId: string, addonName: string) {
    if (await this.isOwnerAccount(userId)) return;
    const subscription = await this.getSubscription(userId);
    if (!subscription.planActive) {
      throw new BadRequestException(
        `${addonName} works only with an active paid plan. Choose a plan first, then add ${addonName}.`,
      );
    }
  }

  /** ₹0 invoice for the signup plan. A failure is logged and never blocks the customer. */
  private async issueSignupInvoice(userId: string, plan: BillingPlan, row: { trialStartedAt?: Date; currentPeriodEnd?: Date }) {
    if (!this.invoices) return;
    try {
      const user = await this.users?.findById(userId).select('email phone').lean().exec();
      const marketDays = isMarketDayPlan(plan);
      await this.invoices.issueSignup({
        userId,
        customerEmail: String((user as { email?: string; phone?: string } | null)?.email || (user as { phone?: string } | null)?.phone || ''),
        planId: plan.id,
        periodStart: row.trialStartedAt ?? new Date(),
        periodEnd: row.currentPeriodEnd,
        note: marketDays
          ? `Free plan on signup · ${plan.marketDaysInPeriod} market-open day(s)`
          : 'Free plan on signup',
      });
    } catch (error) {
      new Logger(BillingService.name).warn(`Signup invoice for ${userId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** New customer's subscription on the owner's signup plan (no Telegram trial add-on). */
  private signupSubscription(userId: Types.ObjectId, plan: BillingPlan, now: Date) {
    const marketDays = isMarketDayPlan(plan);
    const periodEnd = new Date(now);
    periodEnd.setMonth(periodEnd.getMonth() + 1);
    return {
      userId,
      planId: plan.id,
      status: 'trialing' as SubscriptionStatus,
      trialStartedAt: now,
      trialMarketDaysTotal: marketDays ? plan.marketDaysInPeriod || FREE_TRIAL_MARKET_DAYS : undefined,
      currentPeriodEnd: marketDays ? undefined : periodEnd,
      mt5AccountLimit: plan.mt5Accounts,
      activeStrategyLimit: plan.strategies,
      addons: [],
    };
  }

  private buildMarketPeriodSnapshot(row: {
    planId: PlanId;
    status: SubscriptionStatus;
    trialStartedAt?: Date;
    trialMarketDaysTotal?: number;
    createdAt?: Date;
  }, marketDays: boolean) {
    const onMarketPeriod =
      marketDays && (row.status === 'trialing' || row.status === 'active');
    const startedAt = row.trialStartedAt ?? row.createdAt;
    const total = row.trialMarketDaysTotal ?? (row.status === 'trialing' ? FREE_TRIAL_MARKET_DAYS : 0);
    if (!onMarketPeriod || !startedAt || total <= 0) {
      return {
        active: false,
        phase: row.status === 'trialing' ? 'free_trial' : undefined,
        marketDaysTotal: total,
        marketDaysUsed: 0,
        marketDaysRemaining: 0,
        trialStartedAt: undefined as string | undefined,
      };
    }
    const start = new Date(startedAt);
    const used = trialMarketDaysUsed(start);
    const remaining = trialMarketDaysRemaining(start, total);
    const active = isStarterMarketTrialActive(start, total);
    return {
      active,
      phase: row.status === 'trialing' ? 'free_trial' : 'starter_paid',
      marketDaysTotal: total,
      marketDaysUsed: used,
      marketDaysRemaining: remaining,
      trialStartedAt: start.toISOString(),
      marketOpenDaysOnly: true,
    };
  }

  private async syncSubscriptionPeriod<T extends {
    planId: PlanId;
    status: SubscriptionStatus;
    trialStartedAt?: Date;
    trialMarketDaysTotal?: number;
    currentPeriodEnd?: Date;
    createdAt?: Date;
    mt5AccountLimit?: number;
    activeStrategyLimit?: number;
  }>(userId: string, row: T, plan: BillingPlan): Promise<T> {
    const oid = new Types.ObjectId(userId);
    const marketDays = isMarketDayPlan(plan);

    // Every calendar-month plan (pro, nexus and plans the owner created) ends at currentPeriodEnd.
    if (!marketDays && (row.status === 'active' || row.status === 'trialing') && row.currentPeriodEnd) {
      if (new Date(row.currentPeriodEnd).getTime() < Date.now()) {
        await this.subscriptions.updateOne(
          { userId: oid },
          { $set: { status: 'past_due' as SubscriptionStatus } },
        );
        return { ...row, status: 'past_due' as SubscriptionStatus };
      }
      return row;
    }

    // Market-open-day plans (Starter, a free signup plan, …) count IST Mon–Fri from trialStartedAt.
    if (!marketDays || (row.status !== 'trialing' && row.status !== 'active')) {
      return row;
    }

    const patch: Record<string, unknown> = {};
    if (!row.trialStartedAt) {
      const started = row.createdAt ? new Date(row.createdAt) : new Date();
      row.trialStartedAt = started;
      patch.trialStartedAt = started;
    }
    if (!row.trialMarketDaysTotal) {
      if (row.status === 'trialing' && row.planId === 'starter') {
        row.trialMarketDaysTotal = FREE_TRIAL_MARKET_DAYS;
        patch.trialMarketDaysTotal = FREE_TRIAL_MARKET_DAYS;
        row.mt5AccountLimit = FREE_TRIAL_MT5;
        patch.mt5AccountLimit = FREE_TRIAL_MT5;
        row.activeStrategyLimit = FREE_TRIAL_STRATEGIES;
        patch.activeStrategyLimit = FREE_TRIAL_STRATEGIES;
      } else {
        row.trialMarketDaysTotal = plan.marketDaysInPeriod || 10;
        patch.trialMarketDaysTotal = row.trialMarketDaysTotal;
      }
    }

    const total = row.trialMarketDaysTotal!;
    const active = isStarterMarketTrialActive(new Date(row.trialStartedAt!), total);
    if (!active) {
      await this.subscriptions.updateOne(
        { userId: oid },
        { $set: { status: 'past_due' as SubscriptionStatus, ...patch } },
      );
      return { ...row, status: 'past_due' as SubscriptionStatus, ...patch };
    }
    if (Object.keys(patch).length > 0) {
      await this.subscriptions.updateOne({ userId: oid }, { $set: patch });
    }
    return { ...row, ...patch };
  }

  private assertSubscriptionAllowsUse(subscription: {
    planId: string;
    status: string;
    trial?: { active: boolean; phase?: string; marketOpenDaysOnly?: boolean };
  }) {
    if (subscription.status === 'past_due') {
      const label =
        subscription.trial?.phase === 'free_trial'
          ? 'Free trial'
          : subscription.planId === 'starter'
            ? 'Starter plan'
            : 'Subscription';
      throw new ForbiddenException(
        `${label} has ended. Open Billing to renew or upgrade.`,
      );
    }
    if (
      (subscription.status === 'trialing' || subscription.status === 'active') &&
      subscription.trial?.marketOpenDaysOnly &&
      !subscription.trial.active
    ) {
      throw new ForbiddenException(
        subscription.status === 'trialing'
          ? 'Free trial ended (market-open days only). Open Billing to choose a plan.'
          : 'Plan period ended (market-open days only). Open Billing to renew or upgrade.',
      );
    }
  }

  async selectPlan(userId: string, planId: PlanId) {
    const plan = await this.billingPlans.getPlan(planId);
    if (plan.kind === 'addon') {
      throw new BadRequestException(`${plan.name} is an add-on, not a plan.`);
    }
    const oid = new Types.ObjectId(userId);
    const now = new Date();

    if (isMarketDayPlan(plan)) {
      await this.subscriptions.findOneAndUpdate(
        { userId: oid },
        {
          planId: plan.id,
          status: 'active' as SubscriptionStatus,
          trialStartedAt: now,
          trialMarketDaysTotal: plan.marketDaysInPeriod || 10,
          mt5AccountLimit: plan.mt5Accounts,
          activeStrategyLimit: plan.strategies,
          currentPeriodEnd: undefined,
        },
        { upsert: true, returnDocument: 'after' },
      );
      return this.getSubscription(userId);
    }

    const periodEnd = new Date(now);
    periodEnd.setMonth(periodEnd.getMonth() + 1);
    await this.subscriptions.findOneAndUpdate(
      { userId: oid },
      {
        planId,
        status: 'active' as SubscriptionStatus,
        currentPeriodEnd: periodEnd,
        mt5AccountLimit: plan.mt5Accounts,
        activeStrategyLimit: plan.strategies,
        trialStartedAt: undefined,
        trialMarketDaysTotal: undefined,
      },
      { upsert: true, returnDocument: 'after' },
    );
    return this.getSubscription(userId);
  }

  async usage(userId: string) {
    const subscription = await this.getSubscription(userId);
    const ownerId = new Types.ObjectId(userId);
    const [brokerAccounts, enabledAssignments, enabledAutoTrade] = await Promise.all([
      this.brokerAccounts.countDocuments({ ownerId }).exec(),
      this.assignments.countDocuments({ ownerId, enabled: true }).exec(),
      this.autoSessions.countDocuments({ ownerId, enabled: true }).exec(),
    ]);
    const activeStrategies = enabledAssignments + enabledAutoTrade;
    return {
      ...subscription,
      usage: {
        brokerAccounts,
        enabledAssignments,
        enabledAutoTrade,
        activeStrategies,
      },
    };
  }

  async assertCanAddBrokerAccount(userId: string, existingAccountCount: number) {
    if (await this.isOwnerAccount(userId)) return;
    const subscription = await this.getSubscription(userId);
    this.assertSubscriptionAllowsUse(subscription);
    const limit = subscription.limits.mt5Accounts;
    if (existingAccountCount >= limit) {
      throw new ForbiddenException(
        `Your ${subscription.plan.name} plan allows ${limit} MT5 account(s). Upgrade under Billing.`,
      );
    }
  }

  async countActiveStrategySlots(userId: string): Promise<number> {
    const ownerOid = new Types.ObjectId(userId);
    const [enabledAssignments, enabledAutoTrade] = await Promise.all([
      this.assignments.countDocuments({ ownerId: ownerOid, enabled: true }).exec(),
      this.autoSessions.countDocuments({ ownerId: ownerOid, enabled: true }).exec(),
    ]);
    return enabledAssignments + enabledAutoTrade;
  }

  async saveStripeCustomerId(userId: string, stripeCustomerId: string) {
    const oid = new Types.ObjectId(userId);
    await this.subscriptions
      .findOneAndUpdate(
        { userId: oid },
        { $set: { stripeCustomerId: stripeCustomerId.trim() } },
        { upsert: true },
      )
      .exec();
  }

  async getStripeCustomerId(userId: string): Promise<string | undefined> {
    const row = await this.subscriptions.findOne({ userId: new Types.ObjectId(userId) }).lean().exec();
    return row?.stripeCustomerId?.trim() || undefined;
  }

  async findUserIdByStripeCustomer(stripeCustomerId: string): Promise<string | undefined> {
    const row = await this.subscriptions
      .findOne({ stripeCustomerId: stripeCustomerId.trim() })
      .lean()
      .exec();
    return row ? String(row.userId) : undefined;
  }

  async assertCanEnableStrategy(userId: string, currentActiveCount: number) {
    if (await this.isOwnerAccount(userId)) return;
    const subscription = await this.getSubscription(userId);
    this.assertSubscriptionAllowsUse(subscription);
    const limit = subscription.limits.strategies;
    if (currentActiveCount >= limit) {
      throw new ForbiddenException(
        `Your ${subscription.plan.name} plan allows ${limit} active strategy slot(s). Upgrade under Billing.`,
      );
    }
  }

  // ── Feature access ────────────────────────────────────────────────────

  /**
   * For products that are never free (India auto trade): a running paid plan or add-on must list the feature.
   * Ignores PLAN_FEATURE_ACCESS, and the free trial does not count. The owner always has it.
   */
  async hasPaidFeature(userId: string, feature: PlanFeature): Promise<boolean> {
    if (await this.isOwnerAccount(userId)) return true;
    return (await this.getSubscription(userId)).paidFeatures.includes(feature);
  }

  /** Does this customer's plan (or an active add-on) include the feature? Always true when not enforced. */
  async hasFeature(userId: string, feature: PlanFeature): Promise<boolean> {
    if (!this.featureAccessEnforced()) return true;
    if (await this.isOwnerAccount(userId)) return true;
    const subscription = await this.getSubscription(userId);
    return subscription.features.includes(feature);
  }

  // ── Add-ons ───────────────────────────────────────────────────────────

  /**
   * Gives a customer an add-on. A paid month extends an active add-on from its current end; an
   * owner grant adds `days` the same way. Never touches the plan.
   */
  async grantAddon(
    userId: string,
    addonId: string,
    grant: { source: 'payment' | 'admin'; days?: number },
  ) {
    const addon = await this.billingPlans.getPlan(addonId, { includeInactive: grant.source === 'admin' });
    if (addon.kind !== 'addon') throw new BadRequestException(`${addon.name} is not an add-on.`);
    await this.getSubscription(userId); // creates the subscription row if missing
    const oid = new Types.ObjectId(userId);
    const row = await this.subscriptions.findOne({ userId: oid }).lean().exec();
    const existing = (row?.addons ?? []).find((a) => a.planId === addonId);
    const now = new Date();
    // A paused add-on counts its remaining time from now, so nothing already paid for is lost.
    const currentEnd = addonCurrentEnd(existing, now);
    const end = grant.days !== undefined
      ? extendAddonEnd(currentEnd, grant.days, now)
      : addonEndAfterPurchase(currentEnd, now);
    if (existing) {
      await this.subscriptions.updateOne(
        { userId: oid, 'addons.planId': addonId },
        {
          $set: { 'addons.$.currentPeriodEnd': end, 'addons.$.source': grant.source, 'addons.$.grantedAt': now },
          $unset: { 'addons.$.pausedAt': '', 'addons.$.pausedRemainingMs': '' },
        },
      );
    } else {
      await this.subscriptions.updateOne(
        { userId: oid },
        { $push: { addons: { planId: addonId, currentPeriodEnd: end, source: grant.source, grantedAt: now } } },
      );
    }
    return this.getSubscription(userId);
  }

  /** Ends an add-on now (owner action). Open positions are not touched. */
  async revokeAddon(userId: string, addonId: string) {
    const result = await this.subscriptions.updateOne(
      { userId: new Types.ObjectId(userId), 'addons.planId': addonId },
      {
        $set: { 'addons.$.currentPeriodEnd': new Date() },
        $unset: { 'addons.$.pausedAt': '', 'addons.$.pausedRemainingMs': '' },
      },
    );
    if (result.matchedCount === 0) throw new NotFoundException('This customer does not have that add-on.');
    return this.getSubscription(userId);
  }

  // ── Owner changes to a subscription ──────────────────────────────────

  /**
   * Owner edits: plan, status, end date (or extend by days), custom limits (0 = plan default).
   * Changing the plan here does not reset the period; set or extend the end date in the same call.
   * For Starter, extendDays adds market-open days (Starter has no end date).
   */
  async adminUpdateSubscription(
    userId: string,
    patch: {
      planId?: PlanId;
      status?: SubscriptionStatus;
      currentPeriodEnd?: Date;
      extendDays?: number;
      mt5AccountLimit?: number;
      activeStrategyLimit?: number;
    },
  ) {
    const before = await this.getSubscription(userId);
    const set: Record<string, unknown> = {};
    let planAfterIsMarketDays = isMarketDayPlan(before.plan);
    if (patch.planId !== undefined && patch.planId !== before.planId) {
      const plan = await this.billingPlans.getPlan(patch.planId, { includeInactive: true });
      if (plan.kind === 'addon') throw new BadRequestException(`${plan.name} is an add-on, not a plan.`);
      set.planId = plan.id;
      if (isMarketDayPlan(plan)) {
        set.trialStartedAt = new Date();
        set.trialMarketDaysTotal = plan.marketDaysInPeriod || 10;
      }
      planAfterIsMarketDays = isMarketDayPlan(plan);
    }
    if (patch.status !== undefined) set.status = patch.status;
    if (patch.currentPeriodEnd !== undefined) set.currentPeriodEnd = patch.currentPeriodEnd;
    if (patch.extendDays !== undefined && planAfterIsMarketDays) {
      // Starter counts market-open days from trialStartedAt: add market days to its total.
      const total = (set.trialMarketDaysTotal as number | undefined) ?? before.trial.marketDaysTotal ?? 0;
      set.trialMarketDaysTotal = total + patch.extendDays;
      if (patch.status === undefined && before.status === 'past_due') set.status = 'active';
    } else if (patch.extendDays !== undefined) {
      const now = Date.now();
      const from = before.currentPeriodEnd && new Date(before.currentPeriodEnd).getTime() > now
        ? new Date(before.currentPeriodEnd).getTime()
        : now;
      set.currentPeriodEnd = new Date(from + patch.extendDays * 86_400_000);
      // Extending an ended subscription makes it active again.
      if (patch.status === undefined && before.status === 'past_due') set.status = 'active';
    }
    if (patch.mt5AccountLimit !== undefined) set.mt5AccountLimit = patch.mt5AccountLimit;
    if (patch.activeStrategyLimit !== undefined) set.activeStrategyLimit = patch.activeStrategyLimit;
    if (Object.keys(set).length === 0) return { before, after: before };
    await this.subscriptions.updateOne({ userId: new Types.ObjectId(userId) }, { $set: set });
    return { before, after: await this.getSubscription(userId) };
  }
}
/** Starter, or any plan the owner set to "market-open days": counted IST Mon–Fri, no calendar end date. */
function isMarketDayPlan(plan: Pick<BillingPlan, 'id' | 'periodType'>): boolean {
  return plan.id === 'starter' || plan.periodType === 'market_days';
}
