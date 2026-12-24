import type { PlanFeature, PlanKind } from './plan-features';
import type { PlanId } from './subscription.schema';

export type BillingPeriodType = 'market_days' | 'calendar_month';

/** Free signup trial (before any paid Starter). */
export const FREE_TRIAL_MT5 = 1;
export const FREE_TRIAL_STRATEGIES = 1;
export const FREE_TRIAL_MARKET_DAYS = 5;
/** New free-trial customers also get the Telegram auto-trade add-on, for this many days only. */
export const FREE_TRIAL_TELEGRAM_ADDON_DAYS = 1;
export const TELEGRAM_PLAN_ID = 'telegram';
export const TELEGRAM_ADDON_ID = 'telegram_addon';
export const INDIA_PLAN_ID = 'india';
export const INDIA_ADDON_ID = 'india_addon';
/** Pricing-card line of the India Fusion AI agent, on the India plan and add-on. */
export const INDIA_FUSION_LINE = 'India Fusion AI agent: candles, option chain and news → BUY CE / BUY PE alerts';

export type BillingPlanSeed = {
  planId: PlanId;
  kind: PlanKind;
  /** Seeded only into a new catalog row or a row without a feature list; owner edits are kept. */
  featureAccess: PlanFeature[];
  /** New rows only. The Telegram and India plans start hidden until the owner sets a price. */
  active: boolean;
  name: string;
  /** ₹ per period, before GST. */
  priceMonthlyInr: number;
  mt5Accounts: number;
  strategies: number;
  periodType: BillingPeriodType;
  marketDaysInPeriod: number;
  features: string[];
  highlighted?: boolean;
  sortOrder: number;
};

export const DEFAULT_BILLING_PLANS: BillingPlanSeed[] = [
  {
    planId: 'starter',
    kind: 'plan',
    featureAccess: ['auto_trade', 'backtest', 'reports'],
    active: true,
    name: 'Starter',
    priceMonthlyInr: 4200,
    mt5Accounts: 1,
    strategies: 2,
    periodType: 'market_days',
    marketDaysInPeriod: 10,
    sortOrder: 0,
    features: ['1 MT5 account · 2 strategies', '10 market-open days (Sat–Sun excluded)', 'Upgrade to Pro anytime'],
  },
  {
    planId: 'pro',
    kind: 'plan',
    featureAccess: ['auto_trade', 'telegram_signals', 'candlestick', 'india_candlestick', 'backtest', 'reports'],
    active: true,
    name: 'Pro',
    priceMonthlyInr: 8400,
    mt5Accounts: 2,
    strategies: 5,
    periodType: 'calendar_month',
    marketDaysInPeriod: 0,
    sortOrder: 1,
    highlighted: true,
    features: ['2 MT5 accounts · 5 strategies', '1 calendar month', 'Live auto-trade & Telegram'],
  },
  {
    planId: 'nexus',
    kind: 'plan',
    featureAccess: ['auto_trade', 'telegram_signals', 'candlestick', 'india_candlestick', 'fusion_agent', 'multi_trade', 'backtest', 'reports'],
    active: true,
    name: 'Nexus AI',
    priceMonthlyInr: 21000,
    mt5Accounts: 5,
    strategies: 10,
    periodType: 'calendar_month',
    marketDaysInPeriod: 0,
    sortOrder: 2,
    features: ['5 MT5 accounts · 10 strategies', '1 calendar month', 'Multi-account orchestration'],
  },
  {
    planId: TELEGRAM_PLAN_ID,
    kind: 'plan',
    featureAccess: ['telegram_signals', 'telegram_auto_trade', 'reports'],
    active: false,
    name: 'Telegram Auto-Trade',
    priceMonthlyInr: 0,
    mt5Accounts: 1,
    strategies: 0,
    periodType: 'calendar_month',
    marketDaysInPeriod: 0,
    sortOrder: 3,
    features: ['Telegram group signals → MT5 auto-trade', '1 MT5 account', '1 calendar month'],
  },
  {
    planId: TELEGRAM_ADDON_ID,
    kind: 'addon',
    featureAccess: ['telegram_signals', 'telegram_auto_trade'],
    active: false,
    name: 'Telegram Auto-Trade Add-on',
    priceMonthlyInr: 0,
    mt5Accounts: 0,
    strategies: 0,
    periodType: 'calendar_month',
    marketDaysInPeriod: 0,
    sortOrder: 10,
    features: ['Telegram group signals → MT5 auto-trade on your current plan', '1 calendar month'],
  },
  {
    planId: INDIA_PLAN_ID,
    kind: 'plan',
    featureAccess: ['india_auto_trade', 'india_fusion'],
    active: false,
    name: 'India Auto-Trade',
    priceMonthlyInr: 0,
    mt5Accounts: 0,
    strategies: 0,
    periodType: 'calendar_month',
    marketDaysInPeriod: 0,
    sortOrder: 4,
    features: [
      'Paper trading only: no real orders are placed',
      'Index setups → ATM options (NIFTY, BANKNIFTY, SENSEX)',
      INDIA_FUSION_LINE,
      'India only, no forex. With a forex plan, buy the India add-on instead',
      '1 calendar month',
    ],
  },
  {
    planId: INDIA_ADDON_ID,
    kind: 'addon',
    featureAccess: ['india_auto_trade', 'india_fusion'],
    active: false,
    name: 'India Auto-Trade Add-on',
    priceMonthlyInr: 0,
    mt5Accounts: 0,
    strategies: 0,
    periodType: 'calendar_month',
    marketDaysInPeriod: 0,
    sortOrder: 11,
    features: [
      'Paper trading only: no real orders are placed',
      'Index setups → ATM options, on top of your current plan',
      INDIA_FUSION_LINE,
      '1 calendar month',
    ],
  },
];