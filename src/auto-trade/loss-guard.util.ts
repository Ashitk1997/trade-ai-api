/**
 * Loss guard ("early exit + re-entry"): the loss-side companion of profit protection.
 *
 * BUY 4000, SL 3990, buffer 30 pips on XAUUSD (pip 0.1 → 3.0 price):
 *   - exit level X = 3997. When the bid reaches X the whole position is closed (loss ≈ buffer, not the full SL).
 *   - when the bid is back above X (held for `reEntryDelaySec`, and at least that long after the exit),
 *     a market BUY of the original lot is placed with the ORIGINAL SL 3990 and TP.
 *   - X and the original SL stay fixed across cycles. There is no cycle cap: the loop ends for good when
 *     the price touches the original SL (or TP), whether or not a position is open.
 * SELL mirrors this using the ask.
 *
 * It only acts while the broker stop is still beyond X; once profit protection or a trail has moved the
 * stop to X or better, the broker stop protects the trade and the guard stays out of the way.
 */

export type LossGuardBufferMode = 'pips' | 'usd';

export type LossGuardSettings = {
  enabled: boolean;
  /**
   * How the exit distance is given. 'usd': `bufferUsdPer001` dollars of loss per 0.01 lot (0.02 lot = twice that),
   * converted to a price distance with the broker's tick value. 'pips': `bufferPips`. Rows saved before the
   * dollar mode existed have no mode and stay on pips.
   */
  bufferMode: LossGuardBufferMode;
  /** Distance below (BUY) / above (SELL) the entry, in pips, before the position is closed. */
  bufferPips: number;
  /** Loss in account currency (USD) per 0.01 lot before the position is closed (dollar mode). */
  bufferUsdPer001: number;
  /** The price must stay back past the exit level this long (and this long after the exit) before re-entry. */
  reEntryDelaySec: number;
};

export const LOSS_GUARD_DEFAULTS: LossGuardSettings = {
  enabled: false,
  bufferMode: 'usd',
  bufferPips: 30,
  bufferUsdPer001: 1,
  reEntryDelaySec: 10,
};

export const LOSS_GUARD_LIMITS = {
  minPips: 1,
  maxPips: 100_000,
  minUsd: 0.01,
  maxUsd: 100_000,
  minDelaySec: 3,
  maxDelaySec: 600,
} as const;

export function normalizeLossGuard(raw?: Partial<LossGuardSettings> | null): LossGuardSettings {
  if (!raw?.enabled) return { ...LOSS_GUARD_DEFAULTS, enabled: false };
  const pips = Number(raw.bufferPips);
  const usd = Number(raw.bufferUsdPer001);
  const delay = Number(raw.reEntryDelaySec);
  return {
    enabled: true,
    bufferMode: raw.bufferMode === 'usd' ? 'usd' : 'pips',
    bufferUsdPer001: Number.isFinite(usd) && usd > 0
      ? Math.min(LOSS_GUARD_LIMITS.maxUsd, Math.max(LOSS_GUARD_LIMITS.minUsd, Math.round(usd * 100) / 100))
      : LOSS_GUARD_DEFAULTS.bufferUsdPer001,
    bufferPips: Number.isFinite(pips)
      ? Math.min(LOSS_GUARD_LIMITS.maxPips, Math.max(LOSS_GUARD_LIMITS.minPips, pips))
      : LOSS_GUARD_DEFAULTS.bufferPips,
    reEntryDelaySec: Number.isFinite(delay)
      ? Math.min(LOSS_GUARD_LIMITS.maxDelaySec, Math.max(LOSS_GUARD_LIMITS.minDelaySec, Math.round(delay)))
      : LOSS_GUARD_DEFAULTS.reEntryDelaySec,
  };
}

const FX_CODES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'SGD', 'HKD', 'NOK', 'SEK', 'ZAR', 'MXN', 'TRY', 'CNH', 'PLN', 'DKK', 'INR']);

/**
 * Pip size for a broker symbol (handles suffixes such as XAUUSDm, XAUUSD.r, GOLD#). Same grid as the rest of
 * the app (XAUUSD 0.1, JPY pairs 0.01, other FX 0.0001). Returns null for symbols it does not know, so the
 * guard never guesses a distance on an index or CFD.
 */
export function lossGuardPipSize(symbol: string): number | null {
  const s = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return null;
  if (s.startsWith('XAU') || s.startsWith('GOLD')) return 0.1;
  if (s.startsWith('XAG') || s.startsWith('SILVER')) return 0.01;
  if (s.startsWith('BTC')) return 1;
  if (s.startsWith('ETH')) return 0.1;
  const base = s.slice(0, 3);
  const quote = s.slice(3, 6);
  if (s.length >= 6 && FX_CODES.has(base) && FX_CODES.has(quote)) {
    return quote === 'JPY' ? 0.01 : 0.0001;
  }
  return null;
}

/** Broker money per price unit, from the symbol specification (MRPC SymbolParamsMany). */
export type LossGuardSymbolValue = { tickSize: number; tickValue: number };

/**
 * Price distance for "$X loss per 0.01 lot". For 0.01 lot one tick is worth tickValue × 0.01, so
 * X dollars = X / (tickValue × 0.01) ticks = X × 100 × tickSize / tickValue in price. Volume cancels out:
 * 0.02 lot reaches 2X at the same distance. XAUUSD (tick 0.01 = $1/lot): $1 per 0.01 lot = 1.00 price.
 */
export function lossGuardUsdDistance(usdPer001: number, value: LossGuardSymbolValue | null | undefined): number | null {
  if (!(usdPer001 > 0) || !value || !(value.tickSize > 0) || !(value.tickValue > 0)) return null;
  return (usdPer001 * 100 * value.tickSize) / value.tickValue;
}

/** Exit distance in price for these settings, or null when it cannot be known (unknown pip, no tick value). */
export function lossGuardDistance(
  settings: Pick<LossGuardSettings, 'bufferMode' | 'bufferPips' | 'bufferUsdPer001'>,
  symbol: string,
  value?: LossGuardSymbolValue | null,
): number | null {
  if (settings.bufferMode === 'usd') return lossGuardUsdDistance(settings.bufferUsdPer001, value);
  const pip = lossGuardPipSize(symbol);
  if (pip === null || !(settings.bufferPips > 0)) return null;
  return settings.bufferPips * pip;
}

/** Rounding grid for a price: the broker tick size when known, otherwise the pip. */
function lossGuardGrid(symbol: string, value?: LossGuardSymbolValue | null): number | null {
  return value && value.tickSize > 0 ? value.tickSize : lossGuardPipSize(symbol);
}

/** The fixed exit level, or null when the guard cannot apply (unknown distance, no SL, SL inside the buffer). */
export function lossGuardLevels(input: {
  side: 'BUY' | 'SELL';
  symbol: string;
  entryPrice: number;
  stopLoss?: number | null;
  /** Pips (legacy callers). Ignored when `distance` is given. */
  bufferPips?: number;
  /** Price distance from `lossGuardDistance`. */
  distance?: number | null;
  value?: LossGuardSymbolValue | null;
}): { exitPrice: number; stopLoss: number } | null {
  const sl = Number(input.stopLoss);
  const distance =
    input.distance !== undefined
      ? input.distance
      : lossGuardDistance({ bufferMode: 'pips', bufferPips: Number(input.bufferPips), bufferUsdPer001: 0 }, input.symbol);
  const grid = lossGuardGrid(input.symbol, input.value);
  if (distance === null || !(distance > 0) || grid === null || !(input.entryPrice > 0) || !(sl > 0)) return null;
  const pip = grid;
  const exitPrice = input.side === 'BUY' ? input.entryPrice - distance : input.entryPrice + distance;
  // The SL must sit beyond the exit level, otherwise the broker stop already caps the loss.
  if (input.side === 'BUY' ? !(sl < exitPrice) : !(sl > exitPrice)) return null;
  return { exitPrice: roundTo(exitPrice, pip), stopLoss: sl };
}

/** False once the broker stop has been moved to the exit level or better (breakeven, trail, profit book). */
export function lossGuardStopStillWide(side: 'BUY' | 'SELL', currentStopLoss: number | null | undefined, exitPrice: number): boolean {
  const sl = Number(currentStopLoss);
  if (!(sl > 0)) return true;
  return side === 'BUY' ? sl < exitPrice : sl > exitPrice;
}

/** BUY: bid at or below the exit level. SELL: ask at or above it. */
export function lossGuardShouldExit(side: 'BUY' | 'SELL', mark: number, exitPrice: number): boolean {
  if (!(mark > 0) || !(exitPrice > 0)) return false;
  return side === 'BUY' ? mark <= exitPrice : mark >= exitPrice;
}

/** BUY: bid at or below the original SL. SELL: ask at or above it. */
export function lossGuardStopTouched(side: 'BUY' | 'SELL', mark: number, stopLoss: number): boolean {
  if (!(mark > 0) || !(stopLoss > 0)) return false;
  return side === 'BUY' ? mark <= stopLoss : mark >= stopLoss;
}

export function lossGuardTargetTouched(side: 'BUY' | 'SELL', mark: number, takeProfit?: number | null): boolean {
  const tp = Number(takeProfit);
  if (!(mark > 0) || !(tp > 0)) return false;
  return side === 'BUY' ? mark >= tp : mark <= tp;
}

export type LossGuardWaitState = {
  side: 'BUY' | 'SELL';
  exitPrice: number;
  stopLoss: number;
  takeProfit?: number | null;
  exitedAt: Date | string | number;
  /** First time the price was seen back past the exit level since the last dip; null when it is not. */
  backSince?: Date | string | number | null;
};

export type LossGuardWaitDecision =
  | { action: 'complete'; reason: 'stop_touched' | 'target_touched' }
  | { action: 'wait'; backSince: Date | null }
  | { action: 'reenter' };

/** What to do while flat after a loss-guard exit. Pure: the caller persists `backSince`. */
export function lossGuardWaitDecision(
  state: LossGuardWaitState,
  mark: number,
  settings: Pick<LossGuardSettings, 'reEntryDelaySec'>,
  now: Date = new Date(),
): LossGuardWaitDecision {
  if (lossGuardStopTouched(state.side, mark, state.stopLoss)) return { action: 'complete', reason: 'stop_touched' };
  if (lossGuardTargetTouched(state.side, mark, state.takeProfit)) return { action: 'complete', reason: 'target_touched' };
  if (!(mark > 0)) return { action: 'wait', backSince: toDate(state.backSince) };

  const back = state.side === 'BUY' ? mark > state.exitPrice : mark < state.exitPrice;
  if (!back) return { action: 'wait', backSince: null };

  const delayMs = settings.reEntryDelaySec * 1000;
  const since = toDate(state.backSince) ?? now;
  const exitedAt = toDate(state.exitedAt) ?? now;
  if (now.getTime() - since.getTime() >= delayMs && now.getTime() - exitedAt.getTime() >= delayMs) {
    return { action: 'reenter' };
  }
  return { action: 'wait', backSince: since };
}

function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function roundTo(price: number, pip: number): number {
  const decimals = Math.max(0, Math.ceil(-Math.log10(pip)) + 1);
  return Number(price.toFixed(decimals));
}
