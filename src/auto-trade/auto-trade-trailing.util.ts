import { computePeakPctTrailUpdate } from './peak-pct-trail.util';
import { buildTradeLevels } from '../strategies/chart-trade-levels.util';
import { mergeStrategyParams } from '../strategies/strategy-catalog';
import {
  applyGlobalMaxStopLoss,
  capStopLossPointsDistance,
} from '../strategies/stop-loss-cap.util';
import type { SharedExitMode, SharedTrailRule } from '../strategies/shared-exit';
import { StrategyParams } from '../strategies/strategy.types';
import { priceDigits, roundPrice } from './auto-trade-risk.util';

export type ManagedTradePlan = {
  ticket: number;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3?: number;
  trailStage: 0 | 1 | 2 | 3;
  /** GOLD_SCALP setup key (e.g. GOLD_SCALP:signalH4unix) — one live trade per backtest setup. */
  setupKey?: string;
  /** Best price seen while the trade was open (high for buys, low for sells). */
  maxFavorablePrice?: number;
  /** Best price since the entry, never reset (profit protect resets maxFavorablePrice): the HIGH in the trade report. */
  highPrice?: number;
  /** Opening broker SL — step trail ratchets from this level. */
  baselineStopLoss?: number;
  /** Completed point-step triggers already applied to the broker SL. */
  trailStepsApplied?: number;
  /** Peak price where a 50% profit-protect partial was already booked. */
  profitProtectPeakBooked?: number;
  /** Broker already has this plan's SL/TP, including a no-change modify. */
  stopsSynced?: boolean;
  /** Loss guard: fixed exit level and original SL, carried across re-entries. */
  lossGuardExitPrice?: number;
  lossGuardStopLoss?: number;
  lossGuardCycles?: number;
  /** An AI re-entry: its own SL protects it, so no early exit at X; the cycle ends when that SL is hit. */
  lossGuardAi?: boolean;
  /** Shared exit rules (shared-exit.ts): how this trade ends, and where its trailing SL has got to. */
  exitMode?: SharedExitMode;
  /** The target that closes the trade; missing when only the SL does. */
  exitTarget?: 'TP1' | 'TP2' | 'TP3';
  trailRule?: SharedTrailRule;
  trailLockPct?: number;
  /** Real UTC: from when the trailing SL counts the price, and when the order was filled. */
  trailFromSec?: number;
  filledAtSec?: number;
  /** Best price so far at which the trade could have been closed. */
  trailBest?: number;
  /** Candle length of the signal in seconds. */
  signalSec?: number;
  /** SL trail (sl-trail.ts): at this price half is closed and the SL moves to the entry. */
  stepTarget?: number;
  /** Lot size at the fill. */
  lots?: number;
  /** Half already closed at the step or TP1 (nothing is closed when the lot cannot be split); the SL then moves to the entry. */
  tp1Booked?: boolean;
  /** Price and part of the lot of that half close. */
  bookedPrice?: number;
  bookedShare?: number;
  /** Refused half closes: only a pass that knows the lot still open may try again, and after 3 the lot is held whole. */
  stepTries?: number;
};

/** Live bot exits use `simulateHalfProfitTrail` for every strategy when target trailing is on. */
export function strategyUsesBacktestLadderTrail(_strategyId?: string): boolean {
  return true;
}

function readRiskPoint(
  params: StrategyParams,
  input: {
    stopLossPoints?: number;
    takeProfitPoints?: number;
    takeProfit2Points?: number;
    takeProfit3Points?: number;
  },
  key: 'stopLossPoints' | 'takeProfitPoints' | 'takeProfit2Points' | 'takeProfit3Points',
  fallback: number,
): number {
  const fromParams = params[key];
  if (fromParams !== undefined && Number.isFinite(fromParams)) return fromParams;
  const fromInput = input[key];
  if (fromInput !== undefined && Number.isFinite(fromInput)) return fromInput;
  return fallback;
}

/** Live bot params: catalog defaults + session/chart (same merge chain as backtest-report). */
export function mergeLiveStrategyParams(
  strategyId: string,
  session: {
    strategyId?: string;
    strategyParams?: StrategyParams | Record<string, number>;
    stopLossPoints?: number;
    takeProfitPoints?: number;
    takeProfit2Points?: number;
    takeProfit3Points?: number;
    trailBufferPoints?: number;
  },
  baseParams?: StrategyParams | Record<string, number>,
): StrategyParams {
  const sessionStrategyId = session.strategyId ?? strategyId;
  const paramSeed =
    strategyId === sessionStrategyId
      ? { ...(session.strategyParams ?? {}), ...(baseParams ?? {}) }
      : { ...(baseParams ?? {}) };
  const catalogMerged = mergeStrategyParams(strategyId, paramSeed) as StrategyParams;
  const risk = resolveAutoTradeRisk({
    strategyParams: catalogMerged,
    stopLossPoints: session.stopLossPoints,
    takeProfitPoints: session.takeProfitPoints,
    takeProfit2Points: session.takeProfit2Points,
    takeProfit3Points: session.takeProfit3Points,
    trailBufferPoints: session.trailBufferPoints,
  });
  return {
    ...catalogMerged,
    stopLossPoints: capStopLossPointsDistance(risk.stopLossPoints),
    takeProfitPoints: risk.takeProfitPoints,
    takeProfit2Points: risk.takeProfit2Points,
    takeProfit3Points: risk.takeProfit3Points,
    trailBufferPoints: risk.trailBufferPoints,
    trailSlAfterTarget: catalogMerged.trailSlAfterTarget ?? 2,
  };
}

export function resolveAutoTradeRisk(input: {
  strategyParams?: StrategyParams | Record<string, number>;
  stopLossPoints?: number;
  takeProfitPoints?: number;
  takeProfit2Points?: number;
  takeProfit3Points?: number;
  trailBufferPoints?: number;
}) {
  const params = (input.strategyParams ?? {}) as StrategyParams;
  const takeProfitPoints = readRiskPoint(params, input, 'takeProfitPoints', 10);
  const takeProfit2Fallback = takeProfitPoints > 0 ? takeProfitPoints * 2 : 0;
  const takeProfit3Fallback = takeProfitPoints > 0 ? takeProfitPoints * 3 : 0;
  return {
    stopLossPoints: capStopLossPointsDistance(readRiskPoint(params, input, 'stopLossPoints', 10)),
    takeProfitPoints,
    takeProfit2Points: readRiskPoint(params, input, 'takeProfit2Points', takeProfit2Fallback),
    takeProfit3Points: readRiskPoint(params, input, 'takeProfit3Points', takeProfit3Fallback),
    trailBufferPoints: params.trailBufferPoints ?? input.trailBufferPoints ?? 2,
    trailSlAfterTarget: params.trailSlAfterTarget ?? 2,
  };
}

/** Cap strategy structural SL; tighter stops are kept, wider stops capped at 10 pts globally. */
export function capStructuralStopLoss(
  symbol: string,
  side: 'BUY' | 'SELL',
  entryPrice: number,
  strategyStopLoss: number,
  maxStopLossPoints?: number,
): number {
  return applyGlobalMaxStopLoss(symbol, side, entryPrice, strategyStopLoss, maxStopLossPoints);
}

function takeProfitFromPoints(symbol: string, side: 'BUY' | 'SELL', entry: number, points: number): number {
  return side === 'BUY' ? roundPrice(symbol, entry + points) : roundPrice(symbol, entry - points);
}

function stopLossFromPoints(symbol: string, side: 'BUY' | 'SELL', entry: number, points: number): number {
  return side === 'BUY' ? roundPrice(symbol, entry - points) : roundPrice(symbol, entry + points);
}

/**
 * TP point fields of 0 → strategy/chart levels; >0 → distance from entry in points.
 * SL field is max SL cap when strategy supplies stop; otherwise fixed point SL.
 */
export function mergeSessionTradeLevels(input: {
  symbol: string;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  risk: ReturnType<typeof resolveAutoTradeRisk>;
  catalogFallback?: StrategyParams | Record<string, number>;
  strategyLevels?: {
    stopLoss?: number;
    takeProfit1?: number;
    takeProfit2?: number;
    takeProfit3?: number;
  };
}): {
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
} {
  const catalog = (input.catalogFallback ?? {}) as StrategyParams;
  const fallback = buildTradeLevels(input.symbol, input.side, input.entryPrice, {
    stopLossPoints: catalog.stopLossPoints ?? 10,
    takeProfitPoints: catalog.takeProfitPoints ?? 10,
    takeProfit2Points: catalog.takeProfit2Points ?? 20,
    takeProfit3Points: catalog.takeProfit3Points ?? 30,
  });
  const pickTp = (points: number, fb: number, strategy?: number) => {
    if (points > 0) return takeProfitFromPoints(input.symbol, input.side, input.entryPrice, points);
    if (strategy !== undefined && Number.isFinite(strategy) && strategy > 0) return strategy;
    return fb;
  };
  const stratSl = input.strategyLevels?.stopLoss;
  const rawStopLoss =
    stratSl !== undefined && Number.isFinite(stratSl) && stratSl > 0
      ? capStructuralStopLoss(input.symbol, input.side, input.entryPrice, stratSl, input.risk.stopLossPoints)
      : input.risk.stopLossPoints > 0
        ? stopLossFromPoints(
            input.symbol,
            input.side,
            input.entryPrice,
            capStopLossPointsDistance(input.risk.stopLossPoints),
          )
        : fallback.stopLoss;
  const stopLoss = applyGlobalMaxStopLoss(
    input.symbol,
    input.side,
    input.entryPrice,
    rawStopLoss,
    input.risk.stopLossPoints,
  );
  const stratTp3 = input.strategyLevels?.takeProfit3 ?? input.strategyLevels?.takeProfit2;
  return {
    stopLoss,
    takeProfit1: pickTp(input.risk.takeProfitPoints, fallback.takeProfit1, input.strategyLevels?.takeProfit1),
    takeProfit2: pickTp(input.risk.takeProfit2Points, fallback.takeProfit2, input.strategyLevels?.takeProfit2),
    takeProfit3: pickTp(input.risk.takeProfit3Points, fallback.takeProfit3 ?? fallback.takeProfit2, stratTp3),
  };
}

/** Same TP ladder as chart/backtest when the strategy supplies structural levels. */
export function createStructuralManagedTradePlan(input: {
  ticket: number;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3?: number;
  setupKey?: string;
}): ManagedTradePlan {
  return {
    ticket: input.ticket,
    side: input.side,
    entryPrice: input.entryPrice,
    stopLoss: input.stopLoss,
    baselineStopLoss: input.stopLoss,
    takeProfit1: input.takeProfit1,
    takeProfit2: input.takeProfit2,
    takeProfit3: input.takeProfit3 ?? input.takeProfit2,
    setupKey: input.setupKey,
    trailStage: 0,
    trailStepsApplied: 0,
  };
}

export function createManagedTradePlan(input: {
  ticket: number;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  symbol: string;
  risk: ReturnType<typeof resolveAutoTradeRisk>;
  catalogFallback?: StrategyParams | Record<string, number>;
}): ManagedTradePlan {
  const levels = mergeSessionTradeLevels({
    symbol: input.symbol,
    side: input.side,
    entryPrice: input.entryPrice,
    risk: input.risk,
    catalogFallback: input.catalogFallback,
  });
  return {
    ticket: input.ticket,
    side: input.side,
    entryPrice: roundPrice(input.symbol, input.entryPrice),
    stopLoss: levels.stopLoss,
    takeProfit1: levels.takeProfit1,
    takeProfit2: levels.takeProfit2,
    takeProfit3: levels.takeProfit3,
    trailStage: 0,
    baselineStopLoss: levels.stopLoss,
    trailStepsApplied: 0,
  };
}

export function computeTrailUpdate(input: {
  side: 'BUY' | 'SELL';
  markPrice: number;
  plan: ManagedTradePlan;
  trailBufferPoints: number;
  trailSlAfterTarget?: number;
  symbol?: string;
  peakLockPct?: number;
  minProfitLockPoints?: number;
  minProfitLockPeakPoints?: number;
}): { nextStage: 0 | 1 | 2 | 3; stopLoss: number; message: string } | null {
  return computePeakPctTrailUpdate(input);
}

export function syncManagedTradePlans(
  plans: ManagedTradePlan[],
  openTickets: number[],
): ManagedTradePlan[] {
  const open = new Set(openTickets);
  return plans
    .filter((plan) => open.has(plan.ticket))
    .map((plan) => ({
      ...plan,
      trailStage: normalizeTrailStage(plan.trailStage),
    }));
}

function normalizeTrailStage(value: number): 0 | 1 | 2 | 3 {
  if (value >= 3) return 3;
  if (value >= 2) return 2;
  if (value >= 1) return 1;
  return 0;
}

/** Wick high/low — broker SL locks peakLockPct of the move from entry. */
export function computeLadderTrailUpdate(input: {
  side: 'BUY' | 'SELL';
  markPrice: number;
  plan: ManagedTradePlan;
  trailBufferPoints: number;
  symbol?: string;
  peakLockPct?: number;
  minProfitLockPoints?: number;
  minProfitLockPeakPoints?: number;
}): { nextStage: 0 | 1 | 2 | 3; stopLoss: number; message: string } | null {
  return computePeakPctTrailUpdate(input);
}

export function findManagedTradePlan(plans: ManagedTradePlan[], ticket: number): ManagedTradePlan | undefined {
  const row = plans.find((plan) => plan.ticket === ticket);
  if (!row) return undefined;
  return { ...row, trailStage: normalizeTrailStage(row.trailStage) };
}

function stopOnProtectiveSide(side: 'BUY' | 'SELL', entry: number, stopLoss: number): boolean {
  return side === 'BUY' ? stopLoss < entry : stopLoss > entry;
}

function targetOnProfitSide(side: 'BUY' | 'SELL', entry: number, takeProfit: number): boolean {
  return side === 'BUY' ? takeProfit > entry : takeProfit < entry;
}

function minStopDistance(symbol: string): number {
  const digits = priceDigits(symbol);
  return digits <= 3 ? 0.2 : 10 ** (-digits);
}

export function stopsValidForBroker(
  side: 'BUY' | 'SELL',
  marketPrice: number,
  stopLoss: number,
  takeProfit?: number,
  symbol?: string,
): boolean {
  if (!(marketPrice > 0 && stopLoss > 0)) return false;
  if (!stopOnProtectiveSide(side, marketPrice, stopLoss)) return false;
  const minDist = minStopDistance(symbol ?? 'XAUUSD');
  if (Math.abs(marketPrice - stopLoss) + 1e-9 < minDist) return false;
  if (takeProfit !== undefined && takeProfit > 0) {
    if (!targetOnProfitSide(side, marketPrice, takeProfit)) return false;
    if (Math.abs(marketPrice - takeProfit) + 1e-9 < minDist) return false;
  }
  return true;
}

/** Shift structural SL/TP when the fill price differs from the signal bar entry (avoids MT5 10016). */
export function reanchorStopsToMarket(input: {
  symbol: string;
  side: 'BUY' | 'SELL';
  levelEntry: number;
  marketPrice: number;
  stopLoss: number;
  takeProfit?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
}): {
  stopLoss: number;
  takeProfit?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
} {
  const shift = input.marketPrice - input.levelEntry;
  const round = (value: number) => roundPrice(input.symbol, value);
  const shifted = {
    stopLoss: round(input.stopLoss + shift),
    takeProfit: input.takeProfit !== undefined ? round(input.takeProfit + shift) : undefined,
    takeProfit1: input.takeProfit1 !== undefined ? round(input.takeProfit1 + shift) : undefined,
    takeProfit2: input.takeProfit2 !== undefined ? round(input.takeProfit2 + shift) : undefined,
    takeProfit3: input.takeProfit3 !== undefined ? round(input.takeProfit3 + shift) : undefined,
  };
  if (stopsValidForBroker(input.side, input.marketPrice, shifted.stopLoss, shifted.takeProfit, input.symbol)) {
    return shifted;
  }
  const slDist = Math.abs(input.levelEntry - input.stopLoss);
  const tpDist = input.takeProfit !== undefined ? Math.abs(input.takeProfit - input.levelEntry) : undefined;
  const tp1Dist = input.takeProfit1 !== undefined ? Math.abs(input.takeProfit1 - input.levelEntry) : undefined;
  const tp2Dist = input.takeProfit2 !== undefined ? Math.abs(input.takeProfit2 - input.levelEntry) : undefined;
  const tp3Dist = input.takeProfit3 !== undefined ? Math.abs(input.takeProfit3 - input.levelEntry) : undefined;
  const fromDist = (dist: number | undefined, profit: boolean) => {
    if (dist === undefined) return undefined;
    if (profit) {
      return input.side === 'BUY' ? round(input.marketPrice + dist) : round(input.marketPrice - dist);
    }
    return input.side === 'BUY' ? round(input.marketPrice - dist) : round(input.marketPrice + dist);
  };
  return {
    stopLoss: fromDist(slDist, false)!,
    takeProfit: fromDist(tpDist, true),
    takeProfit1: fromDist(tp1Dist, true),
    takeProfit2: fromDist(tp2Dist, true),
    takeProfit3: fromDist(tp3Dist, true),
  };
}

/** Match chart setups: anchor risk levels to the signal bar close when available. */
export function resolveLevelEntryPrice(input: {
  strategyId: string;
  side: 'BUY' | 'SELL';
  tickAsk: number;
  tickBid: number;
  lastBarClose?: number;
}): number {
  if (input.strategyId !== 'AI_MOMENTUM' && input.lastBarClose !== undefined && input.lastBarClose > 0) {
    return input.lastBarClose;
  }
  return input.side === 'BUY' ? input.tickAsk : input.tickBid;
}
