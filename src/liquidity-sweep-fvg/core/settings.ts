import { slTrailOn } from '../../strategies/sl-trail';
import { LsfSettings } from './types';

/** Hard ceiling agreed for this strategy: the stop may never be wider than 10 price points. */
export const LSF_MAX_STOP_LOSS_CEILING = 10;

export const LSF_DEFAULT_SETTINGS: LsfSettings = {
  setupMode: 'SWEEP',
  fixedStopPoints: 0,
  targetPoints: [],
  dayMode: 'BROKER',
  skipShortDays: true,
  minTradingDayHours: 6,
  maxStopLossPoints: LSF_MAX_STOP_LOSS_CEILING,
  oversizedStopAction: 'CLAMP',
  minRewardRisk: 0,
  minFvgPoints: 1,
  pendingExpiryCandles: 30,
  maxBuySetupsPerDay: 1,
  maxSellSetupsPerDay: 1,
  cancelPendingAtDayReset: true,
  allowReentryAfterTp: true,
  takeProfitRewardMultiple: 0,
  fibTargets: [0.786, 0.618, 0.5, 0.382],
  fibAnchor: 'PD',
  exitTarget: 2,
  breakEvenAtR: 1,
  slTrail: false,
};

/**
 * Numeric parameter keys (auto-trade `strategyParams` and backtest params are number bags).
 * Flags are 0/1; `pdDayMode` 0 = broker D1, 1 = IST.
 */
export const LSF_PARAM_DEFAULTS = {
  pdDayMode: 0,
  skipShortDays: 1,
  minTradingDayHours: 6,
  maxStopPoints: LSF_MAX_STOP_LOSS_CEILING,
  minRewardMultiple: 0,
  minFvgPoints: 1,
  pendingExpiryCandles: 30,
  maxBuysPerDay: 1,
  maxSellsPerDay: 1,
  cancelPendingAtDayReset: 1,
  allowReentryAfterTp: 1,
  takeProfitR: 0,
  /** Fib retracement levels (0 = PDH/PDL, 1 = entry). */
  tp1Fib: 0.786,
  tp2Fib: 0.618,
  tp3Fib: 0.5,
  tp4Fib: 0.382,
  /** 1 = PDH/PDL, 0 = current day high/low so far. */
  fibAnchorPd: 1,
  exitTarget: 2,
  breakEvenAtR: 1,
  /** 0 = sweep, 1 = breakout. Set from the strategy id in mergeStrategyParams, never by the user. */
  pdSetupMode: 0,
  /** Breakout strategy only. */
  fixedStopPoints: 10,
  tp1Points: 10,
  tp2Points: 20,
  tp3Points: 30,
  tp4Points: 40,
} as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function resolveLsfSettings(params: Partial<Record<string, number>> = {}): LsfSettings {
  const read = (key: keyof typeof LSF_PARAM_DEFAULTS): number => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : LSF_PARAM_DEFAULTS[key];
  };
  const breakout = read('pdSetupMode') >= 1;
  return {
    setupMode: breakout ? 'BREAKOUT' : 'SWEEP',
    fixedStopPoints: breakout ? clamp(read('fixedStopPoints'), 0.1, LSF_MAX_STOP_LOSS_CEILING) : 0,
    targetPoints: breakout
      ? (['tp1Points', 'tp2Points', 'tp3Points', 'tp4Points'] as const).map((key) => clamp(read(key), 0.1, 5000))
      : [],
    dayMode: read('pdDayMode') >= 1 ? 'IST' : 'BROKER',
    skipShortDays: read('skipShortDays') >= 1,
    minTradingDayHours: clamp(read('minTradingDayHours'), 1, 20),
    maxStopLossPoints: clamp(read('maxStopPoints'), 0.01, LSF_MAX_STOP_LOSS_CEILING),
    // Fixed rule: a wider FVG stop is moved to the limit, never skipped (older saved skip values are ignored).
    oversizedStopAction: 'CLAMP',
    minRewardRisk: clamp(read('minRewardMultiple'), 0, 20),
    minFvgPoints: clamp(read('minFvgPoints'), 0, 1000),
    pendingExpiryCandles: Math.floor(clamp(read('pendingExpiryCandles'), 1, 500)),
    maxBuySetupsPerDay: Math.floor(clamp(read('maxBuysPerDay'), 0, 20)),
    maxSellSetupsPerDay: Math.floor(clamp(read('maxSellsPerDay'), 0, 20)),
    cancelPendingAtDayReset: read('cancelPendingAtDayReset') >= 1,
    allowReentryAfterTp: read('allowReentryAfterTp') >= 1,
    takeProfitRewardMultiple: clamp(read('takeProfitR'), 0, 50),
    fibTargets: (['tp1Fib', 'tp2Fib', 'tp3Fib', 'tp4Fib'] as const).map((key) => clamp(read(key), -5, 0.99)),
    fibAnchor: read('fibAnchorPd') >= 1 ? 'PD' : 'DAY',
    exitTarget: Math.round(clamp(read('exitTarget'), 1, 4)),
    breakEvenAtR: clamp(read('breakEvenAtR'), 0, 50),
    slTrail: slTrailOn(params),
  };
}
