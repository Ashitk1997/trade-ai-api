/**
 * Features a plan or add-on can grant. Manual trading, positions, closes and SL/TP changes are never
 * features: every customer keeps them, so an expired or lower plan can always manage what is open.
 */
export const PLAN_FEATURES = [
  { key: 'auto_trade', label: 'Strategies & AI auto-trade' },
  { key: 'telegram_signals', label: 'Telegram group signals (connect, view, alerts)' },
  { key: 'telegram_auto_trade', label: 'Telegram signal → auto-trade' },
  { key: 'candlestick', label: 'Candlestick strategies' },
  { key: 'india_candlestick', label: 'India candlestick strategies' },
  { key: 'fusion_agent', label: 'Fusion AI agent' },
  { key: 'multi_trade', label: 'Multi-account trade (bulk orders)' },
  { key: 'backtest', label: 'Backtest' },
  { key: 'reports', label: 'Reports' },
] as const;

export type PlanFeature = (typeof PLAN_FEATURES)[number]['key'];

export const ALL_PLAN_FEATURES: PlanFeature[] = PLAN_FEATURES.map((f) => f.key);

export function isPlanFeature(value: string): value is PlanFeature {
  return (ALL_PLAN_FEATURES as string[]).includes(value);
}

/** Plan ids are slugs chosen by the owner, e.g. "telegram" or "pro_yearly". */
export const PLAN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/;

export type PlanKind = 'plan' | 'addon';

export type AddonGrant = {
  planId: string;
  currentPeriodEnd?: Date | string | null;
  source?: string;
};

/** An add-on counts while its period has not ended. */
export function isAddonActive(addon: AddonGrant, now = new Date()): boolean {
  if (!addon.currentPeriodEnd) return false;
  return new Date(addon.currentPeriodEnd).getTime() > now.getTime();
}

/**
 * Features of a customer: those of the plan, plus those of every active add-on.
 * A plan without a feature list (stored before feature access existed) grants everything,
 * which keeps old plans working exactly as before.
 */
export function effectiveFeatures(input: {
  planFeatures?: string[] | null;
  addons: Array<AddonGrant & { features?: string[] | null }>;
  now?: Date;
}): PlanFeature[] {
  const out = new Set<PlanFeature>();
  const base = input.planFeatures == null ? ALL_PLAN_FEATURES : input.planFeatures.filter(isPlanFeature);
  for (const f of base) out.add(f);
  for (const addon of input.addons) {
    if (!isAddonActive(addon, input.now)) continue;
    for (const f of addon.features ?? []) if (isPlanFeature(f)) out.add(f);
  }
  return ALL_PLAN_FEATURES.filter((f) => out.has(f));
}

/** New end of an add-on bought or granted for `days`: extends an active one, else starts now. */
export function extendAddonEnd(current: Date | string | null | undefined, days: number, now = new Date()): Date {
  const base = current && new Date(current).getTime() > now.getTime() ? new Date(current) : new Date(now);
  return new Date(base.getTime() + days * 86_400_000);
}

/** End of a calendar-month period started at `from` (same rule as plan purchases). */
export function addOneMonth(from: Date): Date {
  const end = new Date(from);
  end.setMonth(end.getMonth() + 1);
  return end;
}

/** New end after buying one month of an add-on: an active add-on is extended, an ended one restarts now. */
export function addonEndAfterPurchase(current: Date | string | null | undefined, now = new Date()): Date {
  const base = current && new Date(current).getTime() > now.getTime() ? new Date(current) : new Date(now);
  return addOneMonth(base);
}
