/** Round to cents. All stored amounts pass through this. */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export type BalanceInputs = {
  /** Last balance an admin read from the MRPC provider dashboard; undefined if never recorded. */
  providerBalance?: number;
  providerBalanceAsOf?: Date;
  /** Recharges recorded after providerBalanceAsOf (or all, if no snapshot). */
  rechargesSinceSnapshot: number;
  /** Connected terminal-hours since providerBalanceAsOf (or since the first recharge). */
  usageHoursSinceSnapshot: number;
  /** Configured estimate of the provider's price per terminal-hour. */
  ratePerTerminalHour: number;
  lowBalanceThreshold: number;
};

export type BalanceEstimate = {
  /** Internal estimate. Never present this as the provider's actual balance. */
  estimatedBalance: number;
  estimatedUsageCostSinceSnapshot: number;
  basis: 'provider_snapshot' | 'recharges_only';
  lowBalance: boolean;
};

export function estimateCompanyBalance(input: BalanceInputs): BalanceEstimate {
  const usageCost = round2(Math.max(0, input.usageHoursSinceSnapshot) * Math.max(0, input.ratePerTerminalHour));
  const base = input.providerBalance ?? 0;
  const estimatedBalance = round2(base + input.rechargesSinceSnapshot - usageCost);
  return {
    estimatedBalance,
    estimatedUsageCostSinceSnapshot: usageCost,
    basis: input.providerBalance === undefined ? 'recharges_only' : 'provider_snapshot',
    lowBalance: input.lowBalanceThreshold > 0 && estimatedBalance <= input.lowBalanceThreshold,
  };
}

export type ReconciliationResult = {
  estimatedHours: number;
  estimatedCost: number;
  providerReportedCost: number;
  /** provider − estimate. Positive: the provider charged more than we estimated. */
  variance: number;
  /** |variance| / providerReportedCost, 0 when the provider charged nothing. */
  varianceRatio: number;
  withinTolerance: boolean;
};

export function reconcileMonth(input: {
  usageHours: number;
  ratePerTerminalHour: number;
  providerReportedCost: number;
  /** Accepted |varianceRatio|, e.g. 0.05 for 5 %. */
  tolerance: number;
}): ReconciliationResult {
  const estimatedHours = round2(Math.max(0, input.usageHours));
  const estimatedCost = round2(estimatedHours * Math.max(0, input.ratePerTerminalHour));
  const providerReportedCost = round2(Math.max(0, input.providerReportedCost));
  const variance = round2(providerReportedCost - estimatedCost);
  const varianceRatio = providerReportedCost > 0 ? Math.abs(variance) / providerReportedCost : (estimatedCost > 0 ? 1 : 0);
  return {
    estimatedHours,
    estimatedCost,
    providerReportedCost,
    variance,
    varianceRatio: Math.round(varianceRatio * 10_000) / 10_000,
    withinTolerance: varianceRatio <= Math.max(0, input.tolerance),
  };
}
