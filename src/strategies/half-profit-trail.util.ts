import { priceDigits } from './chart-trade-levels.util';
import { PriceBar } from './strategy.types';

export type HalfProfitTrailSetup = {
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  time: number;
};

export type HalfProfitTrailOutcome = {
  exit: 'STOP_LOSS' | 'TARGET_1' | 'TARGET_2' | 'TARGET_3' | 'OPEN';
  exitPrice: number;
  exitTime: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
};

export function roundTrailPx(symbol: string | undefined, value: number): number {
  const digits = priceDigits(symbol ?? 'XAUUSD');
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function markLadderTargetTouches(
  side: 'BUY' | 'SELL',
  entry: number,
  tp1: number,
  tp2: number,
  tp3: number,
  price: number,
  hits: { tp1Hit: boolean; tp2Hit: boolean; tp3Hit: boolean },
) {
  const dir = side === 'BUY' ? 1 : -1;
  if ((price - entry) * dir >= (tp1 - entry) * dir - 1e-9) hits.tp1Hit = true;
  if ((price - entry) * dir >= (tp2 - entry) * dir - 1e-9) hits.tp2Hit = true;
  if ((price - entry) * dir >= (tp3 - entry) * dir - 1e-9) hits.tp3Hit = true;
}

export function normalizePeakTrailLockPct(value: number | undefined, fallback = 50): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(99, Math.max(1, Math.round(value)));
}

export function resolveTrailPeakLockPct(params?: { trailPeakLockPct?: number }): number {
  return normalizePeakTrailLockPct(params?.trailPeakLockPct);
}

/** SL locks peakTrailLockPct of the best favorable move from entry (default 50%). */
export function halfProfitTrailStopLevel(
  side: 'BUY' | 'SELL',
  entry: number,
  peakFavorable: number,
  peakLockPct = 50,
): number | null {
  const lock = normalizePeakTrailLockPct(peakLockPct) / 100;
  if (side === 'BUY') {
    const gained = peakFavorable - entry;
    if (gained <= 0) return null;
    return entry + gained * lock;
  }
  const gained = entry - peakFavorable;
  if (gained <= 0) return null;
  return entry - gained * lock;
}

export function peakFavorableFromBar(side: 'BUY' | 'SELL', peak: number, bar: PriceBar): number {
  return side === 'BUY' ? Math.max(peak, bar.high) : Math.min(peak, bar.low);
}

export function peakFavorableFromMark(side: 'BUY' | 'SELL', peak: number, markPrice: number): number {
  return side === 'BUY' ? Math.max(peak, markPrice) : Math.min(peak, markPrice);
}

export function tightenStopLossFromHalfTrail(input: {
  side: 'BUY' | 'SELL';
  entry: number;
  currentStop: number;
  peakFavorable: number;
  symbol?: string;
  peakLockPct?: number;
}): number | null {
  const level = halfProfitTrailStopLevel(input.side, input.entry, input.peakFavorable, input.peakLockPct);
  if (level === null) return null;
  const rounded = roundTrailPx(input.symbol, level);
  if (input.side === 'BUY') {
    if (rounded <= input.currentStop + 1e-9) return null;
    return rounded;
  }
  if (rounded >= input.currentStop - 1e-9) return null;
  return rounded;
}

export function ladderTrailStageFromPeak(
  side: 'BUY' | 'SELL',
  peak: number,
  tp1: number,
  tp2: number,
  tp3: number,
): 0 | 1 | 2 | 3 {
  const touched = (level: number) => (side === 'BUY' ? peak >= level - 1e-9 : peak <= level + 1e-9);
  if (touched(tp3)) return 3;
  if (touched(tp2)) return 2;
  if (touched(tp1)) return 1;
  return 0;
}

export type HalfProfitTrailSimOptions = {
  symbol?: string;
  /** Fixed take-profit exit (TP1/TP2/TP3 only backtest). Omit for ladder / ALL. */
  takeProfitExit?: { price: number; exit: HalfProfitTrailOutcome['exit'] };
  /** Bar time must be strictly greater when omitted. */
  entryTime?: number;
  /** When true, the bar at `entryTime` is included (limit fill on entry candle). */
  fromEntryBarInclusive?: boolean;
  /** Peak-profit lock % for trailed SL (default 50). */
  peakLockPct?: number;
};

/**
 * Bar walk: peak updates → SL ratchets to 50% of best move (before & after TP1).
 * Exits on trailed SL, optional fixed TP, or OPEN at last bar.
 */
export function simulateHalfProfitTrail(
  setup: HalfProfitTrailSetup,
  bars: PriceBar[],
  options: HalfProfitTrailSimOptions = {},
): HalfProfitTrailOutcome {
  const hits = { tp1Hit: false, tp2Hit: false, tp3Hit: false };
  let stopLoss = setup.stopLoss;
  let peak = setup.entryPrice;
  const after = options.entryTime ?? setup.time;
  const start = bars.findIndex((bar) =>
    options.fromEntryBarInclusive ? bar.time >= after : bar.time > after,
  );
  if (start < 0) {
    const last = bars[bars.length - 1];
    return { exit: 'OPEN', exitPrice: setup.entryPrice, exitTime: last?.time ?? after, ...hits };
  }

  for (let i = start; i < bars.length; i += 1) {
    const bar = bars[i];
    peak = peakFavorableFromBar(setup.side, peak, bar);
    markLadderTargetTouches(
      setup.side,
      setup.entryPrice,
      setup.takeProfit1,
      setup.takeProfit2,
      setup.takeProfit3,
      setup.side === 'BUY' ? bar.high : bar.low,
      hits,
    );
    const trailed = tightenStopLossFromHalfTrail({
      side: setup.side,
      entry: setup.entryPrice,
      currentStop: stopLoss,
      peakFavorable: peak,
      symbol: options.symbol,
      peakLockPct: options.peakLockPct,
    });
    if (trailed !== null) stopLoss = trailed;

    const stopHit = setup.side === 'BUY' ? bar.low <= stopLoss : bar.high >= stopLoss;
    if (stopHit) {
      return { exit: 'STOP_LOSS', exitPrice: stopLoss, exitTime: bar.time, ...hits };
    }

    if (options.takeProfitExit) {
      const { price, exit } = options.takeProfitExit;
      const targetHit = setup.side === 'BUY' ? bar.high >= price : bar.low <= price;
      if (targetHit) {
        markLadderTargetTouches(
          setup.side,
          setup.entryPrice,
          setup.takeProfit1,
          setup.takeProfit2,
          setup.takeProfit3,
          price,
          hits,
        );
        return { exit, exitPrice: price, exitTime: bar.time, ...hits };
      }
    }
  }

  const last = bars[bars.length - 1];
  peak = peakFavorableFromBar(setup.side, peak, last);
  markLadderTargetTouches(
    setup.side,
    setup.entryPrice,
    setup.takeProfit1,
    setup.takeProfit2,
    setup.takeProfit3,
    setup.side === 'BUY' ? last.high : last.low,
    hits,
  );
  return { exit: 'OPEN', exitPrice: last.close, exitTime: last.time, ...hits };
}