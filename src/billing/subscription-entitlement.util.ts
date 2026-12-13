export type SubscriptionView = {
  planId: string;
  status: string;
  trial?: { active: boolean; phase?: string; marketOpenDaysOnly?: boolean };
};

export type AutomationEntitlement = { allowed: true } | { allowed: false; reason: string };

/**
 * May this customer open NEW automated entries (Telegram / Fusion auto-trade)?
 *
 * Only gates new entries. Callers must never use this to close positions, block SL/TP changes,
 * block manual closes or disconnect terminals; existing positions stay managed after expiry.
 * Mirrors BillingService.assertSubscriptionAllowsUse.
 */
export function evaluateAutomationEntitlement(subscription: SubscriptionView): AutomationEntitlement {
  if (subscription.status === 'past_due') {
    return { allowed: false, reason: 'Subscription has ended; new automated entries are paused until renewal.' };
  }
  if (subscription.status === 'canceled') {
    return { allowed: false, reason: 'Subscription is canceled; new automated entries are paused.' };
  }
  if (
    (subscription.status === 'trialing' || subscription.status === 'active')
    && subscription.trial?.marketOpenDaysOnly
    && !subscription.trial.active
  ) {
    return {
      allowed: false,
      reason: subscription.status === 'trialing'
        ? 'Free trial ended; new automated entries are paused until a plan is purchased.'
        : 'Plan period ended; new automated entries are paused until renewal.',
    };
  }
  return { allowed: true };
}
