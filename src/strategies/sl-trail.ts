import { partialCloseVolume } from '../auto-trade/profit-protect.util';
import { roundTrailPx } from './half-profit-trail.util';
import type { PriceBar } from './strategy.types';

/**
 * "SL trail" (strategy parameter slTrail: 1 = on, missing = off): at a first level (the step) half of the lot is closed
 * and the SL of the rest moves to the entry; the rest ends at the target or at the entry. A lot that cannot be halved
 * (0.01) is held whole: only its SL moves. The step is TP1; when TP1 is itself the exit, it is half of the way there.
 * Strategies without a target take the step at 1R (as far as the SL). Backtest and auto trade use the same rule.
 */
export const SL_TRAIL_PARAM = 'slTrail';

type Side = 'BUY' | 'SELL';
export type SlTrailTarget = 'TP1' | 'TP2' | 'TP3';

export function slTrailOn(params: object | undefined | null): boolean {
  return Number((params as Record<string, unknown> | undefined | null)?.[SL_TRAIL_PARAM] ?? 0) >= 1;
}

/** Part of the lot that is closed at the step: 0 when the lot cannot be split. */
export function slTrailShare(lots: number): number {
  return lots > 0 ? partialCloseVolume(lots, 50) / lots : 0;
}

/** Points of a whole trade: `share` of it closed at the step, the rest at the end. */
export function slTrailPoints(stepPoints: number, restPoints: number, lots: number): number {
  const share = slTrailShare(lots);
  return stepPoints * share + restPoints * (1 - share);
}

/** Price of the step when the trade ends at `target`; `tp1` is the first target of the strategy. */
export function slTrailStep(symbol: string | undefined, entry: number, tp1: number, target: number): number {
  const tp1First = Math.abs(target - entry) > Math.abs(tp1 - entry) + 1e-9;
  return roundTrailPx(symbol, tp1First ? tp1 : (entry + target) / 2);
}

/** Step of a strategy that has no target: as far from the entry as its SL. */
export function slTrailRiskStep(entry: number, stopLoss: number): number {
  return entry + (entry - stopLoss);
}

export function slTrailReached(side: Side, price: number, level: number): boolean {
  return side === 'BUY' ? price >= level - 1e-9 : price <= level + 1e-9;
}

/**
 * What the candle in which the step was reached means for the rest: the target when that was reached too, the entry
 * when the candle closed back beyond it, else the trade goes on.
 */
export function slTrailStepBar(side: Side, bar: PriceBar, entry: number, target?: number): 'TARGET' | 'ENTRY' | null {
  if (target !== undefined && slTrailReached(side, side === 'BUY' ? bar.high : bar.low, target)) return 'TARGET';
  return slTrailReached(side === 'BUY' ? 'SELL' : 'BUY', bar.close, entry) ? 'ENTRY' : null;
}

export interface SlTrailOutcome {
  exit: 'STOP_LOSS' | 'BREAKEVEN' | 'TARGET_1' | 'TARGET_2' | 'TARGET_3' | 'OPEN';
  exitPrice: number;
  exitTime: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  /** Price at which half was closed; missing when the step was not reached. */
  stepPrice?: number;
}

/** Follows one trade over the candles after its entry. A candle that touches the SL and a target counts as the SL. */
export function simulateSlTrail(
  setup: { side: Side; entry: number; stopLoss: number; tp1: number; tp2: number; tp3: number; time: number },
  bars: PriceBar[],
  options: { target: SlTrailTarget; symbol?: string; fromEntryBarInclusive?: boolean },
): SlTrailOutcome {
  const { side, entry } = setup;
  const levels = { TP1: setup.tp1, TP2: setup.tp2, TP3: setup.tp3 };
  const target = levels[options.target];
  const step = slTrailStep(options.symbol, entry, setup.tp1, target);
  const start = bars.findIndex((bar) => (options.fromEntryBarInclusive ? bar.time >= setup.time : bar.time > setup.time));
  const last = bars[bars.length - 1];
  let best = entry;
  let stepped = false;
  const end = (exit: SlTrailOutcome['exit'], exitPrice: number, exitTime: number): SlTrailOutcome => {
    const hit = (level: number) => slTrailReached(side, best, level) && Math.abs(level - entry) > 1e-9;
    return { exit, exitPrice, exitTime, tp1Hit: hit(setup.tp1), tp2Hit: hit(setup.tp2), tp3Hit: hit(setup.tp3), ...(stepped ? { stepPrice: step } : {}) };
  };
  if (start < 0) return end('OPEN', entry, last?.time ?? setup.time);
  const targetExit = `TARGET_${options.target[2]}` as SlTrailOutcome['exit'];
  for (let i = start; i < bars.length; i += 1) {
    const bar = bars[i];
    const stop = stepped ? entry : setup.stopLoss;
    if (side === 'BUY' ? bar.low <= stop : bar.high >= stop) return end(stepped ? 'BREAKEVEN' : 'STOP_LOSS', stop, bar.time);
    const reached = side === 'BUY' ? bar.high : bar.low;
    // Nothing beyond the exit was ever held.
    const top = slTrailReached(side, reached, target) ? target : reached;
    if (slTrailReached(side, top, best)) best = top;
    if (!stepped) {
      if (!slTrailReached(side, reached, step)) continue;
      stepped = true;
      const now = slTrailStepBar(side, bar, entry, target);
      if (now === 'TARGET') return end(targetExit, target, bar.time);
      if (now === 'ENTRY') return end('BREAKEVEN', entry, bar.time);
    } else if (slTrailReached(side, reached, target)) return end(targetExit, target, bar.time);
  }
  return end('OPEN', last.close, last.time);
}
