import { evaluateAutomationEntitlement } from '../../billing/subscription-entitlement.util';
import { estimateCompanyBalance, reconcileMonth, round2 } from './company-billing.util';

describe('round2', () => {
  it('rounds to cents without float drift', () => {
    expect(round2(0.1 + 0.2)).toBe(0.3);
    expect(round2(1.005)).toBe(1.01);
    expect(round2(-2.345)).toBe(-2.34);
  });
});

describe('estimateCompanyBalance', () => {
  it('starts from the provider snapshot, adds later recharges, subtracts estimated usage', () => {
    const estimate = estimateCompanyBalance({
      providerBalance: 100,
      providerBalanceAsOf: new Date('2026-12-01T00:00:00Z'),
      rechargesSinceSnapshot: 50,
      usageHoursSinceSnapshot: 240,
      ratePerTerminalHour: 0.05,
      lowBalanceThreshold: 20,
    });
    expect(estimate).toEqual({
      estimatedBalance: 138,
      estimatedUsageCostSinceSnapshot: 12,
      basis: 'provider_snapshot',
      lowBalance: false,
    });
  });

  it('flags low balance at or below the threshold', () => {
    const estimate = estimateCompanyBalance({
      rechargesSinceSnapshot: 30,
      usageHoursSinceSnapshot: 200,
      ratePerTerminalHour: 0.1,
      lowBalanceThreshold: 10,
    });
    expect(estimate.basis).toBe('recharges_only');
    expect(estimate.estimatedBalance).toBe(10);
    expect(estimate.lowBalance).toBe(true);
  });

  it('never alerts when no threshold is configured', () => {
    const estimate = estimateCompanyBalance({
      rechargesSinceSnapshot: 0,
      usageHoursSinceSnapshot: 1_000,
      ratePerTerminalHour: 1,
      lowBalanceThreshold: 0,
    });
    expect(estimate.estimatedBalance).toBe(-1_000);
    expect(estimate.lowBalance).toBe(false);
  });
});

describe('reconcileMonth', () => {
  it('reports provider − estimate variance and tolerance', () => {
    const result = reconcileMonth({ usageHours: 7_200, ratePerTerminalHour: 0.01, providerReportedCost: 75, tolerance: 0.05 });
    expect(result).toEqual({
      estimatedHours: 7_200,
      estimatedCost: 72,
      providerReportedCost: 75,
      variance: 3,
      varianceRatio: 0.04,
      withinTolerance: true,
    });
  });

  it('fails tolerance on large variances', () => {
    const result = reconcileMonth({ usageHours: 100, ratePerTerminalHour: 1, providerReportedCost: 150, tolerance: 0.05 });
    expect(result.variance).toBe(50);
    expect(result.withinTolerance).toBe(false);
  });

  it('treats an estimate against a zero provider charge as full variance', () => {
    const result = reconcileMonth({ usageHours: 10, ratePerTerminalHour: 1, providerReportedCost: 0, tolerance: 0.05 });
    expect(result.varianceRatio).toBe(1);
    expect(result.withinTolerance).toBe(false);
  });
});

describe('evaluateAutomationEntitlement', () => {
  it('allows active paid plans and active trials', () => {
    expect(evaluateAutomationEntitlement({ planId: 'pro', status: 'active' })).toEqual({ allowed: true });
    expect(evaluateAutomationEntitlement({ planId: 'starter', status: 'trialing', trial: { active: true } }))
      .toEqual({ allowed: true });
  });

  it('pauses new automated entries for past_due, canceled and ended starter periods', () => {
    expect(evaluateAutomationEntitlement({ planId: 'pro', status: 'past_due' }).allowed).toBe(false);
    expect(evaluateAutomationEntitlement({ planId: 'nexus', status: 'canceled' }).allowed).toBe(false);
    expect(evaluateAutomationEntitlement({ planId: 'starter', status: 'trialing', trial: { active: false, marketOpenDaysOnly: true } }).allowed)
      .toBe(false);
    expect(evaluateAutomationEntitlement({ planId: 'starter', status: 'active', trial: { active: false, marketOpenDaysOnly: true } }).allowed)
      .toBe(false);
  });

  it('applies the market-day rule to any market-day plan (e.g. a free signup plan), not to calendar plans', () => {
    expect(evaluateAutomationEntitlement({ planId: 'free', status: 'trialing', trial: { active: false, marketOpenDaysOnly: true } }).allowed)
      .toBe(false);
    expect(evaluateAutomationEntitlement({ planId: 'free', status: 'trialing', trial: { active: true, marketOpenDaysOnly: true } }).allowed)
      .toBe(true);
    // A calendar-month trial has no market-day snapshot; its end date is handled by status.
    expect(evaluateAutomationEntitlement({ planId: 'pro', status: 'trialing', trial: { active: false } }).allowed)
      .toBe(true);
  });
});
