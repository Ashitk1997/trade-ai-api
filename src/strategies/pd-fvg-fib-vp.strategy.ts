/**
 * PDH_PDL_FVG_FIB — "PDH/PDL Liquidity Sweep + FVG" (id kept for existing sessions and screens).
 * PDL wick sweep → later bullish M15 FVG → BUY limit at FVG high, SL FVG low, TP PDH (mirrored for SELL).
 * PDH_PDL_BREAKOUT_FVG — "PDH/PDL Breakout + FVG": candle close below PDL → later bearish FVG → SELL limit at
 * FVG low; close above PDH → later bullish FVG → BUY limit at FVG high. Fixed SL and TP distances.
 * All decisions come from the shared engine in liquidity-sweep-fvg/core (backtest, chart and live use it).
 */
import {
  LsfEngineOptions,
  LsfEngineResult,
  LsfSignal,
  resolveLsfSettings,
  runLsfEngine,
} from '../liquidity-sweep-fvg/core';
import { MT5_TF } from './mt5-timeframes';
import { completedBars } from './smc/smc-detect';
import { PriceBar, StrategyId, StrategyParams, TradeSignal } from './strategy.types';
import { XAUUSD_MRPC_PERIOD_SEC, XAUUSD_MRPC_TF } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';

export const PD_FVG_SIGNAL_TF = XAUUSD_MRPC_TF.M15;
export const PD_FVG_SIGNAL_TF_SEC = XAUUSD_MRPC_PERIOD_SEC.M15;
export const PD_FVG_LIVE_M15_MAX = 2000;
export const PD_FVG_LIVE_D1_MAX = 400;
/** MT5 PERIOD_D1 (16408). 16390 is H6 and would turn every 6 hours into a "trading day". */
export const PD_FVG_D1_TF = MT5_TF.D1;

/**
 * MetaRPC bar times are broker server time; candles carry timeUtc. Returns server − UTC (0 when unknown),
 * so "is this candle closed" checks compare server-time bars with server-time now.
 */
export function brokerServerOffsetSec(bars: PriceBar[]): number {
  for (let i = bars.length - 1; i >= 0 && i >= bars.length - 20; i -= 1) {
    const { time, timeUtc } = bars[i];
    if (typeof timeUtc === 'number' && timeUtc > 0) return Math.round((time - timeUtc) / 1800) * 1800;
  }
  return 0;
}

export interface PdFvgFibVpBarSet {
  /** Closed M15 candles plus the forming one (for display); the engine drops the forming candle. */
  m15: PriceBar[];
  /** Broker D1 candles including the forming day (its boundaries are used, never its range). */
  d1: PriceBar[];
}

/** MetaRPC price history loader for live chart, forward-test, and auto-trade. */
export async function loadPdFvgFibVpBarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<PdFvgFibVpBarSet> {
  const [m15Raw, d1Raw] = await Promise.all([
    load(PD_FVG_SIGNAL_TF, PD_FVG_LIVE_M15_MAX),
    load(PD_FVG_D1_TF, PD_FVG_LIVE_D1_MAX),
  ]);
  return {
    m15: barsForPdFvgScan(m15Raw, PD_FVG_SIGNAL_TF_SEC, nowSec),
    d1: [...d1Raw].sort((a, b) => a.time - b.time),
  };
}

/** Closed M15 candles plus the current forming candle (display only). */
export function barsForPdFvgScan(raw: PriceBar[], periodSec: number, realNowSec: number): PriceBar[] {
  if (!raw.length) return [];
  const sorted = [...raw].sort((a, b) => a.time - b.time);
  const nowSec = realNowSec + brokerServerOffsetSec(sorted);
  const closed = completedBars(sorted, periodSec, nowSec);
  if (!closed.length) return sorted;
  const lastClosed = closed[closed.length - 1];
  const nextOpen = lastClosed.time + periodSec;
  const forming = sorted.find((bar) => bar.time === nextOpen);
  if (forming && forming.time + periodSec > nowSec) {
    return [...closed, forming];
  }
  return closed;
}

/** Runs the shared engine on closed candles only: M15, or `options.periodSec` in a backtest. */
export function runPdSweepFvgEngine(
  bars: PriceBar[],
  paramsInput: StrategyParams | Record<string, number>,
  symbol = 'XAUUSD',
  d1Bars?: PriceBar[],
  options: LsfEngineOptions & { nowSec?: number } = {},
): LsfEngineResult {
  // options.nowSec is real time; bars are broker server time.
  const nowSec = (options.nowSec ?? Math.floor(Date.now() / 1000)) + brokerServerOffsetSec(bars);
  const periodSec = options.periodSec ?? PD_FVG_SIGNAL_TF_SEC;
  const closed = completedBars(bars, periodSec, nowSec);
  return runLsfEngine({
    symbol,
    bars: closed,
    d1: d1Bars,
    settings: resolveLsfSettings(paramsInput as Partial<Record<string, number>>),
    options: { ...options, nowSec, periodSec },
  });
}

export interface PdFvgFibVpSetup {
  signalId: string;
  side: 'BUY' | 'SELL';
  /** Close time of the candle that confirmed the FVG (limit order placed). */
  signalTime: number;
  /** Open time of the candle in which the limit filled. */
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  /** Exit target (one of takeProfits). */
  takeProfit: number;
  /** TP1–TP4: Fib retracement 0.786 / 0.618 / 0.5 / 0.382 of PDH/PDL (0) ↔ entry (1) (configurable). */
  takeProfits: number[];
  /** Which of TP1–TP4 closes the trade (1-based). */
  exitTarget: number;
  pdh: number;
  pdl: number;
  fvgLower: number;
  fvgUpper: number;
  reentry: boolean;
  reason: string;
  exit: 'TP' | 'SL' | 'OPEN';
  exitTime?: number;
  exitPrice?: number;
  ambiguous: boolean;
  /** Closed by the break-even stop (SL moved to entry after +1R). */
  breakEven: boolean;
  /** SL trail: points of the half closed at the step and of the rest. */
  parts?: { step: number; rest: number };
  /** Best price reached before the exit (also for stopped trades) and its distance from entry. */
  maxFavorablePrice?: number;
  maxFavorablePoints?: number;
  targetsHit: boolean[];
}

function signalReason(signal: LsfSignal, pdh: number, pdl: number): string {
  if (signal.takeProfitSource === 'POINTS') {
    const level = signal.side === 'BUY' ? `Close above PDH ${pdh}` : `Close below PDL ${pdl}`;
    return `${level} → ${signal.side === 'BUY' ? 'bullish' : 'bearish'} M15 FVG. ${signal.side} limit at FVG ${signal.side === 'BUY' ? 'high' : 'low'} ${signal.entry}, `
      + `SL ${signal.initialStopLoss}, ${signal.takeProfits.map((price, k) => `TP${k + 1} ${price}`).join(' / ')}`
      + `${signal.breakEvenAt !== undefined ? ' · SL moved to entry' : ''}`
      + `${signal.sequence > 0 ? ' · re-entry' : ''}.`;
  }
  const sweep = signal.side === 'BUY' ? `PDL ${pdl}` : `PDH ${pdh}`;
  const edge = signal.side === 'BUY' ? 'high' : 'low';
  return `${sweep} swept → ${signal.side === 'BUY' ? 'bullish' : 'bearish'} M15 FVG. ${signal.side} limit at FVG ${edge} ${signal.entry}, `
    + `SL ${signal.initialStopLoss}${signal.stopClamped ? ' (capped)' : ''}, `
    + `${signal.takeProfits.map((price, k) => `TP${k + 1} ${price}`).join(' / ')} (Fib retracement ${signal.side === 'BUY' ? 'PDH' : 'PDL'} ↔ entry)`
    + `${signal.breakEvenAt !== undefined ? ' · SL moved to entry' : ''}`
    + `${signal.sequence > 0 ? ' · re-entry' : ''}.`;
}

/** Filled trades (limit reached after the setup) for backtest and chart P&L. */
export function setupsFromEngine(result: LsfEngineResult): PdFvgFibVpSetup[] {
  const fvgById = new Map(result.fvgs.map((fvg) => [fvg.fvgId, fvg]));
  const levelsByDay = new Map(result.levels.filter((row) => row !== null).map((row) => [row!.dayKey, row!]));
  const out: PdFvgFibVpSetup[] = [];
  for (const signal of result.signals) {
    if (signal.order.status !== 'FILLED' || signal.order.filledAt === undefined) continue;
    const fvg = fvgById.get(signal.fvgId);
    const levels = levelsByDay.get(signal.dayKey);
    const pdh = levels?.pdh ?? (signal.side === 'BUY' ? signal.takeProfit : signal.initialStopLoss);
    const pdl = levels?.pdl ?? (signal.side === 'SELL' ? signal.takeProfit : signal.initialStopLoss);
    out.push({
      signalId: signal.signalId,
      side: signal.side,
      signalTime: signal.createdAt,
      entryTime: signal.order.filledAt,
      entryPrice: signal.order.fillPrice ?? signal.entry,
      stopLoss: signal.initialStopLoss,
      takeProfit: signal.takeProfit,
      takeProfits: signal.takeProfits,
      exitTarget: signal.takeProfits.indexOf(signal.takeProfit) + 1 || signal.takeProfits.length,
      pdh,
      pdl,
      fvgLower: fvg?.low ?? Math.min(signal.entry, signal.initialStopLoss),
      fvgUpper: fvg?.high ?? Math.max(signal.entry, signal.initialStopLoss),
      reentry: signal.sequence > 0,
      reason: signalReason(signal, pdh, pdl),
      exit: signal.trade?.exit ?? 'OPEN',
      exitTime: signal.trade?.exitTime,
      exitPrice: signal.trade?.exitPrice,
      ambiguous: signal.trade?.ambiguous ?? false,
      breakEven: signal.trade?.breakEven ?? false,
      ...(signal.trade?.parts ? { parts: signal.trade.parts } : {}),
      maxFavorablePrice: signal.trade?.maxFavorablePrice,
      maxFavorablePoints: signal.trade?.maxFavorablePoints,
      targetsHit: signal.trade?.targetsHit ?? signal.takeProfits.map(() => false),
    });
  }
  return out;
}

export function scanPdFvgFibVpSetups(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  symbol = 'XAUUSD',
  d1Bars?: PriceBar[],
  options: LsfEngineOptions & { nowSec?: number } = {},
): PdFvgFibVpSetup[] {
  return setupsFromEngine(runPdSweepFvgEngine(bars, paramsInput, symbol, d1Bars, options));
}

export function latestPdLevels(bars: PriceBar[], d1Bars?: PriceBar[], paramsInput?: StrategyParams) {
  const result = runPdSweepFvgEngine(bars, paramsInput ?? {}, 'XAUUSD', d1Bars);
  const levels = result.levels.at(-1);
  const last = bars.at(-1);
  if (!levels || !last) return null;
  return { pdh: levels.pdh, pdl: levels.pdl, fromTime: levels.dayStart, toTime: last.time };
}

/**
 * Forward test / alerts: BUY or SELL when the latest closed candle created a pending limit setup.
 * The entry is a limit price, not a market order.
 */
export function evaluatePdFvgFibVpLive(input: {
  strategyId?: StrategyId;
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  d1Bars?: PriceBar[];
  nowSec?: number;
}): {
  signal: TradeSignal;
  note?: string;
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
  alertKey?: string;
} {
  const result = runPdSweepFvgEngine(input.bars, input.params, input.symbol, input.d1Bars, { nowSec: input.nowSec });
  const levels = result.levels.at(-1);
  if (!levels) {
    return { signal: 'HOLD', note: 'PDH/PDL + FVG is waiting for a completed previous trading day.' };
  }
  const breakout = input.strategyId === 'PDH_PDL_BREAKOUT_FVG';
  const lastDay = levels.dayKey;
  const sweeps = result.sweeps.filter((sweep) => sweep.dayKey === lastDay).map((sweep) => sweep.direction);
  const pending = result.signals.filter((signal) => signal.order.status === 'PENDING');
  const fresh = pending.at(-1);
  if (!fresh) {
    const swept = sweeps.length ? ` ${breakout ? 'Broken' : 'Swept'} today: ${sweeps.join(', ')}.` : ` No ${breakout ? 'breakout' : 'sweep'} yet today.`;
    return { signal: 'HOLD', note: `PDH ${levels.pdh} / PDL ${levels.pdl}.${swept} No pending FVG limit setup.` };
  }
  return {
    signal: fresh.side,
    alertKey: `${input.strategyId ?? 'PDH_PDL_FVG_FIB'}:${fresh.signalId}`,
    note: signalReason(fresh, levels.pdh, levels.pdl),
    entryPrice: fresh.entry,
    stopLoss: fresh.stopLoss,
    takeProfit: fresh.takeProfit,
    takeProfit1: fresh.takeProfit,
    takeProfit2: fresh.takeProfit,
    takeProfit3: fresh.takeProfit,
  };
}
