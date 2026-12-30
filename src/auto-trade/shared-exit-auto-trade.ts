import {
  BACKTEST_TRAIL_LOCK_PCT, backtestExitRule, bestClosePrice, sharedExitMode, type SharedExitMode, sharedLevelsTradable, trailedStop,
} from '../strategies/shared-exit';
import { slTrailReached, slTrailStep } from '../strategies/sl-trail';
import { resolveVolatilityParams, volatilityAtrSeries } from '../strategies/volatility-breakout.strategy';
import type { LiveSignalEvaluation, PriceBar, StrategyParams } from '../strategies/strategy.types';
import { type ManagedTradePlan, reanchorStopsToMarket } from './auto-trade-trailing.util';

/** The backtest enters at the open of the candle. After this long the price is no longer that open: no entry. */
export function entryWindowSeconds(signalSec: number): number {
  return signalSec <= 300 ? 120 : signalSec <= 1_800 ? 180 : 600;
}

export type SharedEntry =
  | { take: true; side: 'BUY' | 'SELL'; key: string; mode: SharedExitMode; target?: number; plan: Omit<ManagedTradePlan, 'ticket'> }
  | { take: false; note?: string };

/**
 * Decides on the entry of one setup, as the backtest does: once per setup, when its entry candle opens, with SL
 * and targets at the same distance from the real entry price. `lastSetupKey` is the setup entered before.
 */
export function sharedEntry(input: {
  symbol: string;
  evaluation: LiveSignalEvaluation;
  exitMode?: unknown;
  lastSetupKey?: string;
  openSetupKeys: Array<string | undefined>;
  strategyId?: string;
  params?: StrategyParams;
  tick: { bid: number; ask: number };
}): SharedEntry {
  const { evaluation, tick } = input;
  const { signal: side, alertKey: key, entryPrice, stopLoss, takeProfit1, takeProfit2, takeProfit3 } = evaluation;
  if ((side !== 'BUY' && side !== 'SELL') || !key || !entryPrice || !stopLoss || !takeProfit1 || !takeProfit2 || !takeProfit3) {
    return { take: false };
  }
  if (key === input.lastSetupKey || input.openSetupKeys.includes(key)) return { take: false };
  // The entry candle has no price yet: wait for its open.
  if (evaluation.setupAgeSec === undefined) return { take: false };
  // The candle length of the signal comes with it; without one the longest is the safe guess for the trailing SL.
  const signalSec = evaluation.signalSec ?? 14_400;
  if (evaluation.setupAgeSec > entryWindowSeconds(signalSec)) {
    return { take: false, note: `Setup ${key} not taken: its candle opened ${Math.round(evaluation.setupAgeSec / 60)} minutes ago, and the backtest enters only at the open.` };
  }
  const mode = sharedExitMode(input.exitMode);
  const rule = backtestExitRule(input.strategyId, mode, input.params);
  const wanted = { TP1: takeProfit1, TP2: takeProfit2, TP3: takeProfit3 };
  if (!sharedLevelsTradable(entryPrice, stopLoss, rule.target && wanted[rule.target])) {
    return { take: false, note: `Setup ${key} not taken: its ${rule.target ? `SL or ${rule.target}` : 'SL'} is too close to the entry for a broker order.` };
  }
  const market = side === 'BUY' ? tick.ask : tick.bid;
  const levels = reanchorStopsToMarket({
    symbol: input.symbol, side, levelEntry: entryPrice, marketPrice: market, stopLoss, takeProfit1, takeProfit2, takeProfit3,
  });
  const plan = {
    side, entryPrice: market, stopLoss: levels.stopLoss, takeProfit1: levels.takeProfit1!, takeProfit2: levels.takeProfit2!, takeProfit3: levels.takeProfit3!,
    trailStage: 0 as const, setupKey: key, exitMode: mode, exitTarget: rule.target, trailRule: rule.trail, trailLockPct: rule.lockPct,
    trailFromSec: evaluation.trailFromSec, signalSec,
  };
  const target = planTarget(plan);
  if (rule.trail !== 'STEP' || target === undefined) return { take: true, side, key, mode, target, plan };
  return { take: true, side, key, mode, target, plan: { ...plan, stepTarget: slTrailStep(input.symbol, market, plan.takeProfit1, target) } };
}

/** The target that is at the broker; none when only the SL ends the trade. */
export function planTarget(
  plan: Pick<ManagedTradePlan, 'exitTarget' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3'>,
): number | undefined {
  if (!plan.exitTarget) return undefined;
  return plan.exitTarget === 'TP1' ? plan.takeProfit1 : plan.exitTarget === 'TP2' ? plan.takeProfit2 : plan.takeProfit3 ?? plan.takeProfit2;
}

/** SL and targets moved with the real fill price, so their distance stays the one of the strategy. */
export function planAtFill(symbol: string, plan: Omit<ManagedTradePlan, 'ticket'>, fill: number): Omit<ManagedTradePlan, 'ticket'> {
  if (!(fill > 0) || Math.abs(fill - plan.entryPrice) < 1e-9) return plan;
  const moved = reanchorStopsToMarket({
    symbol, side: plan.side, levelEntry: plan.entryPrice, marketPrice: fill, stopLoss: plan.stopLoss,
    takeProfit1: plan.takeProfit1, takeProfit2: plan.takeProfit2, takeProfit3: plan.takeProfit3,
  });
  return {
    ...plan, entryPrice: fill, stopLoss: moved.stopLoss,
    takeProfit1: moved.takeProfit1!, takeProfit2: moved.takeProfit2!, takeProfit3: moved.takeProfit3,
    ...(plan.stepTarget === undefined ? {} : { stepTarget: Math.round((plan.stepTarget + fill - plan.entryPrice) * 1e5) / 1e5 }),
  };
}

/** Best price since the fill, from the price now and the 1-minute candles that began after it. */
export function stepReached(plan: ManagedTradePlan, input: { nowSec: number; bid: number; ask: number; bars?: PriceBar[] }): boolean {
  if (plan.stepTarget === undefined || input.nowSec < (plan.trailFromSec ?? 0)) return false;
  return slTrailReached(plan.side, bestSince(plan, input), plan.stepTarget);
}

const utcOf = (bar: PriceBar) => bar.timeUtc || bar.time;

function bestSince(plan: ManagedTradePlan, input: { nowSec: number; bid: number; ask: number; bars?: PriceBar[] }): number {
  const spread = Math.max(0, input.ask - input.bid);
  // A 1-minute candle that was already open at the fill can hold a price from before it.
  const from = Math.max(plan.trailFromSec ?? 0, Math.ceil((plan.filledAtSec ?? input.nowSec) / 60) * 60);
  const seen = (input.bars ?? []).filter((bar) => utcOf(bar) >= from);
  return [...seen, { high: input.bid, low: input.bid }].reduce(
    (value, bar) => bestClosePrice(plan.side, value, bar, spread), plan.trailBest ?? plan.entryPrice,
  );
}

/**
 * SL that keeps half of the best move, as in the backtest. The backtest sees only finished candles; here the best
 * move is that of the price now and of the 1-minute candles (`bars`, optional) that began after the fill.
 */
export function followPeakTrail(
  plan: ManagedTradePlan,
  input: { nowSec: number; bid: number; ask: number; symbol: string; bars?: PriceBar[] },
): { best: number; stopLoss: number } | null {
  if (plan.trailRule !== 'PEAK' || input.nowSec < (plan.trailFromSec ?? 0)) return null;
  const best = bestSince(plan, input);
  return {
    best,
    stopLoss: trailedStop({
      side: plan.side, fill: plan.entryPrice, stopLoss: plan.stopLoss, best, lockPct: plan.trailLockPct ?? BACKTEST_TRAIL_LOCK_PCT, symbol: input.symbol,
    }),
  };
}

/** Volatility Breakout: the SL follows the close of each finished candle at 2 ATR, as in its backtest. `bars` are closed. */
export function followAtrTrail(plan: ManagedTradePlan, bars: PriceBar[], params: StrategyParams, spread: number): number {
  const { atrPeriod, trailAtrMultiplier } = resolveVolatilityParams(params);
  const atr = volatilityAtrSeries(bars, atrPeriod);
  const dir = plan.side === 'BUY' ? 1 : -1;
  return bars.reduce((stop, bar, i) => {
    const width = atr[i];
    if (utcOf(bar) < (plan.trailFromSec ?? Infinity) || !width) return stop;
    // Candles are bid prices; a SELL is closed at the ask.
    const next = Math.round((bar.close - dir * width * trailAtrMultiplier + (dir < 0 ? spread : 0)) * 100) / 100;
    return (next - stop) * dir > 0 ? next : stop;
  }, plan.stopLoss);
}
