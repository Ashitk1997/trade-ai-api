/**
 * Features a plan or add-on can grant. Manual trading, positions, closes and SL/TP changes are never
 * features: every customer keeps them, so an expired or lower plan can always manage what is open.
 */
export const PLAN_FEATURES = [
  { key: 'auto_trade', label: 'Strategies & AI auto-trade' },
  { key: 'telegram_signals', label: 'Telegram group signals (connect, view, alerts)' },
  { key: 'telegram_auto_trade', label: 'Telegram signal → auto-trade' },
  { key: 'candlestick', label: 'Candlestick strategies' },
  { key: 'india_candlestick', label: 'India Index Strategies alerts' },
  { key: 'india_auto_trade', label: 'India auto trade (index options)' },
  { key: 'india_fusion', label: 'India Fusion AI agent (index alerts, paper)' },
  { key: 'fusion_agent', label: 'Fusion AI agent' },
  { key: 'multi_trade', label: 'Multi-account trade (bulk orders)' },
  { key: 'backtest', label: 'Backtest' },
  { key: 'reports', label: 'Reports' },
] as const;

export type PlanFeature = (typeof PLAN_FEATURES)[number]['key'];

export const ALL_PLAN_FEATURES: PlanFeature[] = PLAN_FEATURES.map((f) => f.key);

/** Sold on their own: granted only when a plan or add-on lists them, never by an old plan without a list. */
const SEPARATELY_SOLD: PlanFeature[] = ['india_auto_trade', 'india_fusion'];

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
  pausedRemainingMs?: number | null;
  pausedAt?: Date | string | null;
};

/** Only bought add-ons need a paid plan. Owner grants ('admin') and the free-trial one ('trial') always run. */
export function addonNeedsPlan(addon: AddonGrant): boolean {
  return addon.source === 'payment';
}

export function isAddonPaused(addon: AddonGrant): boolean {
  return (addon.pausedRemainingMs ?? 0) > 0;
}

/**
 * What to do with a bought add-on given whether a paid plan is active:
 * - no plan, add-on still has time → pause it from `pauseAt` (when the plan ended, never before it was granted);
 * - plan active, add-on paused → resume with the time that was left, from now.
 */
export function addonPauseChange(
  addon: AddonGrant & { grantedAt?: Date | string | null },
  planActive: boolean,
  now: Date,
  planEndedAt?: Date | null,
): { pause: { at: Date; remainingMs: number } } | { resume: { end: Date } } | null {
  if (!addonNeedsPlan(addon)) return null;
  if (planActive) {
    return isAddonPaused(addon) ? { resume: { end: new Date(now.getTime() + addon.pausedRemainingMs!) } } : null;
  }
  if (isAddonPaused(addon) || !addon.currentPeriodEnd) return null;
  let at = planEndedAt && planEndedAt.getTime() < now.getTime() ? planEndedAt : now;
  if (addon.grantedAt && new Date(addon.grantedAt).getTime() > at.getTime()) at = new Date(addon.grantedAt);
  const remainingMs = new Date(addon.currentPeriodEnd).getTime() - at.getTime();
  return remainingMs > 0 ? { pause: { at, remainingMs } } : null;
}

/** Current end of an add-on for extending it: a paused one counts its remaining time from now. */
export function addonCurrentEnd(addon: AddonGrant | undefined, now = new Date()): Date | undefined {
  if (!addon) return undefined;
  if (isAddonPaused(addon)) return new Date(now.getTime() + addon.pausedRemainingMs!);
  return addon.currentPeriodEnd ? new Date(addon.currentPeriodEnd) : undefined;
}

/** An add-on counts while its period has not ended. */
export function isAddonActive(addon: AddonGrant, now = new Date()): boolean {
  if (!addon.currentPeriodEnd) return false;
  return new Date(addon.currentPeriodEnd).getTime() > now.getTime();
}

/**
 * Features of a customer: those of the plan, plus those of every active add-on.
 * A plan without a feature list (stored before feature access existed) grants everything,
 * except what is sold separately, which keeps old plans working exactly as before.
 */
export function effectiveFeatures(input: {
  planFeatures?: string[] | null;
  addons: Array<AddonGrant & { features?: string[] | null }>;
  now?: Date;
}): PlanFeature[] {
  const out = new Set<PlanFeature>();
  const base = input.planFeatures == null
    ? ALL_PLAN_FEATURES.filter((f) => !SEPARATELY_SOLD.includes(f))
    : input.planFeatures.filter(isPlanFeature);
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
