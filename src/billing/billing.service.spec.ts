jest.mock('@nestjs/common', () => {
  class HttpException extends Error {}
  return {
    Injectable: () => (target: Function) => target,
    ForbiddenException: class ForbiddenException extends HttpException {},
  };
});
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

import { ForbiddenException } from '@nestjs/common';
import { BillingService } from './billing.service';
import type { BillingPlanService } from './billing-plan.service';

const starterPlan = {
  id: 'starter' as const,
  name: 'Starter',
  priceMonthlyInr: 0,
  mt5Accounts: 1,
  strategies: 3,
  features: [],
};

describe('BillingService entitlements', () => {
  const subscriptions = {
    findOne: jest.fn(),
    create: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockReturnValue({ exec: async () => ({ acknowledged: true }) }),
  };
  const brokerAccounts = { countDocuments: jest.fn() };
  const assignments = { countDocuments: jest.fn() };
  const autoSessions = { countDocuments: jest.fn() };
  const billingPlans = {
    getPlan: jest.fn().mockResolvedValue(starterPlan),
    listPlans: jest.fn().mockResolvedValue([starterPlan]),
    // Plans/add-ons by id; empty → getSubscription falls back to getPlan.
    featureMap: jest.fn().mockResolvedValue(new Map()),
  };

  function service() {
    return new BillingService(
      subscriptions as never,
      brokerAccounts as never,
      assignments as never,
      autoSessions as never,
      billingPlans as unknown as BillingPlanService,
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    subscriptions.findOne.mockReturnValue({
      lean: () => ({
        exec: async () => ({
          planId: 'starter',
          status: 'trialing',
          mt5AccountLimit: 1,
          activeStrategyLimit: 3,
          trialStartedAt: new Date(),
          trialMarketDaysTotal: 5,
        }),
      }),
    });
  });

  it('blocks broker account over plan limit', async () => {
    const billing = service();
    await expect(billing.assertCanAddBrokerAccount('507f1f77bcf86cd799439011', 1)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('allows broker account under plan limit', async () => {
    const billing = service();
    await expect(billing.assertCanAddBrokerAccount('507f1f77bcf86cd799439011', 0)).resolves.toBeUndefined();
  });

  describe('owner (super_admin) account', () => {
    const ownerId = '507f1f77bcf86cd799439012';
    function withUsers(role: string) {
      const users = { findById: jest.fn(() => ({ select: () => ({ lean: () => ({ exec: async () => ({ role }) }) }) })) };
      const billing = new BillingService(
        subscriptions as never,
        brokerAccounts as never,
        assignments as never,
        autoSessions as never,
        billingPlans as unknown as BillingPlanService,
        { get: (k: string) => (k === 'PLAN_FEATURE_ACCESS' ? 'true' : undefined) } as never,
        users as never,
      );
      return { billing, users };
    }

    it('has no account or strategy limits and every feature', async () => {
      const { billing, users } = withUsers('super_admin');
      await expect(billing.assertCanAddBrokerAccount(ownerId, 50)).resolves.toBeUndefined();
      await expect(billing.assertCanEnableStrategy(ownerId, 50)).resolves.toBeUndefined();
      await expect(billing.hasFeature(ownerId, 'fusion_agent')).resolves.toBe(true);
      await expect(billing.automationEntitlement(ownerId)).resolves.toEqual({ allowed: true });
      const sub = await billing.getSubscription(ownerId);
      expect(sub.owner).toBe(true);
      expect(sub.features).toContain('telegram_auto_trade');
      expect(sub.limits.mt5Accounts).toBeGreaterThan(100);
      expect(users.findById).toHaveBeenCalledTimes(1); // cached
    });

    it('a normal user keeps plan limits', async () => {
      const { billing } = withUsers('user');
      await expect(billing.assertCanAddBrokerAccount(ownerId, 1)).rejects.toBeInstanceOf(ForbiddenException);
      const sub = await billing.getSubscription(ownerId);
      expect(sub.owner).toBe(false);
    });
  });

  describe('new customer', () => {
    const freePlan = {
      id: 'free', kind: 'plan', name: 'FREE', priceMonthlyInr: 420, mt5Accounts: 1, strategies: 1,
      periodType: 'market_days', marketDaysInPeriod: 2, features: [], featureAccess: ['auto_trade'], active: true,
      sortOrder: 50, defaultForNewCustomers: true,
    };
    function newCustomer(signupPlan: unknown) {
      subscriptions.findOne.mockReturnValue({ lean: () => ({ exec: async () => null }) });
      subscriptions.create.mockImplementation(async (doc: Record<string, unknown>) => ({ toObject: () => ({ ...doc }) }));
      (billingPlans as Record<string, jest.Mock>).getSignupPlan = jest.fn().mockResolvedValue(signupPlan);
      billingPlans.getPlan.mockResolvedValue(signupPlan ?? starterPlan);
    }
    afterEach(() => billingPlans.getPlan.mockResolvedValue(starterPlan));

    it('gets the owner signup plan: its market days and limits, no Telegram trial add-on', async () => {
      newCustomer(freePlan);
      const sub = await service().getSubscription('507f1f77bcf86cd799439013');
      const created = subscriptions.create.mock.calls[0][0];
      expect(created).toMatchObject({ planId: 'free', status: 'trialing', trialMarketDaysTotal: 2, mt5AccountLimit: 1, activeStrategyLimit: 1, addons: [] });
      expect(created.currentPeriodEnd).toBeUndefined();
      expect(sub.planId).toBe('free');
      expect(sub.trial.marketDaysTotal).toBe(2);
    });

    it('issues one ₹0 signup invoice for the signup plan', async () => {
      newCustomer(freePlan);
      const invoices = { issueSignup: jest.fn().mockResolvedValue({}) };
      const users = { findById: jest.fn(() => ({ select: () => ({ lean: () => ({ exec: async () => ({ email: 'new@example.com', role: 'user' }) }) }) })) };
      const billing = new BillingService(
        subscriptions as never, brokerAccounts as never, assignments as never, autoSessions as never,
        billingPlans as unknown as BillingPlanService, undefined, users as never, invoices as never,
      );
      await billing.getSubscription('507f1f77bcf86cd799439015');
      expect(invoices.issueSignup).toHaveBeenCalledTimes(1);
      expect(invoices.issueSignup.mock.calls[0][0]).toMatchObject({
        userId: '507f1f77bcf86cd799439015', customerEmail: 'new@example.com', planId: 'free',
      });
    });

    it('does not issue a signup invoice for the Starter fallback', async () => {
      newCustomer(null);
      const invoices = { issueSignup: jest.fn() };
      const billing = new BillingService(
        subscriptions as never, brokerAccounts as never, assignments as never, autoSessions as never,
        billingPlans as unknown as BillingPlanService, undefined, undefined, invoices as never,
      );
      await billing.getSubscription('507f1f77bcf86cd799439016');
      expect(invoices.issueSignup).not.toHaveBeenCalled();
    });

    it('falls back to the Starter trial (with the Telegram trial add-on) when no signup plan is set', async () => {
      newCustomer(null);
      await service().getSubscription('507f1f77bcf86cd799439014');
      const created = subscriptions.create.mock.calls[0][0];
      expect(created.planId).toBe('starter');
      expect((created.addons as Array<{ source: string }>)[0].source).toBe('trial');
    });
  });

  it('blocks strategy slots at plan limit', async () => {
    const billing = service();
    await expect(billing.assertCanEnableStrategy('507f1f77bcf86cd799439011', 3)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});