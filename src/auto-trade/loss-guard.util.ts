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
 *
 * Re-entry trades and profit protection (only when the account/session has profit protection on):
 *   - a re-entry books as soon as the price gives back `retracePct` of its move above the re-entry price, with
 *     no minimum move beyond a small nudge (10 pips; XAUUSD 1.0). Re-entry 3997.5, peak 4002.5, 50% → books at 4000.
 *   - 0.01 lot closes in full; a bigger position books `bookPct` of its lots and the rest keeps running.
 *   - after a full close the cycle continues: the next re-entry waits for the price to pass that peak again
 *     (or, if it falls back below X first, for the usual "back past X").
 *
 * AI re-entry (`aiReentry`, off by default): while flat with the price between the original SL and X, re-enter
 * early when the owner's Fusion score for the symbol points the trade's way (≥ `aiReentryMinScore`, fresh) and the
 * price has bounced a nudge off its worst level since the exit. That trade gets its own SL `aiReentrySlPoints`
 * away, no early exit at X, and the cycle ends when that SL is hit.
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
  /** Re-enter early (between the SL and X) when the Fusion direction agrees. */
  aiReentry: boolean;
  /** Stop distance (price points) for an AI re-entry. */
  aiReentrySlPoints: number;
  /** Fusion score (0–10) the trade's way needed for an AI re-entry. */
  aiReentryMinScore: number;
};

export const LOSS_GUARD_DEFAULTS: LossGuardSettings = {
  enabled: false,
  bufferMode: 'usd',
  bufferPips: 30,
  bufferUsdPer001: 1,
  reEntryDelaySec: 10,
  aiReentry: false,
  aiReentrySlPoints: 5,
  aiReentryMinScore: 5,
};

export const LOSS_GUARD_LIMITS = {
  minPips: 1,
  maxPips: 100_000,
  minUsd: 0.01,
  maxUsd: 100_000,
  minDelaySec: 3,
  maxDelaySec: 600,
  minAiSlPoints: 0.1,
  maxAiSlPoints: 5000,
  minAiScore: 1,
  maxAiScore: 10,
} as const;

export function normalizeLossGuard(raw?: Partial<LossGuardSettings> | null): LossGuardSettings {
  if (!raw?.enabled) return { ...LOSS_GUARD_DEFAULTS, enabled: false };
  const pips = Number(raw.bufferPips);
  const usd = Number(raw.bufferUsdPer001);
  const delay = Number(raw.reEntryDelaySec);
  const aiSl = Number(raw.aiReentrySlPoints);
  const aiScore = Number(raw.aiReentryMinScore);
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
    aiReentry: raw.aiReentry === true,
    aiReentrySlPoints: Number.isFinite(aiSl) && aiSl > 0
      ? Math.min(LOSS_GUARD_LIMITS.maxAiSlPoints, Math.max(LOSS_GUARD_LIMITS.minAiSlPoints, aiSl))
      : LOSS_GUARD_DEFAULTS.aiReentrySlPoints,
    aiReentryMinScore: Number.isFinite(aiScore) && aiScore > 0
      ? Math.min(LOSS_GUARD_LIMITS.maxAiScore, Math.max(LOSS_GUARD_LIMITS.minAiScore, aiScore))
      : LOSS_GUARD_DEFAULTS.aiReentryMinScore,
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
  /** Needed for the AI re-entry (nudge size, price rounding). */
  symbol?: string;
  exitPrice: number;
  stopLoss: number;
  takeProfit?: number | null;
  exitedAt: Date | string | number;
  /** First time the price was seen back past the exit level since the last dip; null when it is not. */
  backSince?: Date | string | number | null;
  /** After a profit book closed a re-entry in full: re-enter only past this peak (cleared on a fall back below X). */
  reentryLevel?: number | null;
  /** Worst price since the exit (BUY: lowest bid, SELL: highest ask), for the AI re-entry bounce. */
  worstSinceExit?: number | null;
};

export type LossGuardWaitDecision =
  | { action: 'complete'; reason: 'stop_touched' | 'target_touched' }
  | { action: 'wait'; backSince: Date | null; reentryLevel: number | null; worstSinceExit: number | null }
  | { action: 'reenter'; ai: false }
  | { action: 'reenter'; ai: true; stopLoss: number; score: number };

/** Small move used as the re-entry profit gate and the AI bounce: 10 pips (XAUUSD 1.0), or 1.0 when unknown. */
export function lossGuardNudge(symbol?: string): number {
  const pip = symbol ? lossGuardPipSize(symbol) : null;
  return pip ? pip * 10 : 1;
}

/** Price is on the loss side of X (between the original SL and X while the SL is untouched). */
export function lossGuardBelowExit(side: 'BUY' | 'SELL', mark: number, exitPrice: number): boolean {
  return side === 'BUY' ? mark < exitPrice : mark > exitPrice;
}

/** Whether an AI re-entry could fire now, so the caller only looks up the Fusion score when it matters. */
export function lossGuardWantsAiScore(
  state: Pick<LossGuardWaitState, 'side' | 'exitPrice' | 'stopLoss'>,
  mark: number,
  settings: Pick<LossGuardSettings, 'aiReentry'>,
): boolean {
  if (!settings.aiReentry || !(mark > 0)) return false;
  if (lossGuardStopTouched(state.side, mark, state.stopLoss)) return false;
  return lossGuardBelowExit(state.side, mark, state.exitPrice);
}

/**
 * What to do while flat after a loss-guard exit (or a full profit book of a re-entry). Pure: the caller
 * persists `backSince`, `reentryLevel` and `worstSinceExit`. `aiScore` is the owner's fresh Fusion score for the
 * symbol (+ = BUY, − = SELL), or null when there is none.
 */
export function lossGuardWaitDecision(
  state: LossGuardWaitState,
  mark: number,
  settings: Pick<LossGuardSettings, 'reEntryDelaySec'> & Partial<Pick<LossGuardSettings, 'aiReentry' | 'aiReentrySlPoints' | 'aiReentryMinScore'>>,
  now: Date = new Date(),
  aiScore: number | null = null,
): LossGuardWaitDecision {
  const keep = {
    backSince: toDate(state.backSince),
    reentryLevel: state.reentryLevel ?? null,
    worstSinceExit: state.worstSinceExit ?? null,
  };
  if (lossGuardStopTouched(state.side, mark, state.stopLoss)) return { action: 'complete', reason: 'stop_touched' };
  if (lossGuardTargetTouched(state.side, mark, state.takeProfit)) return { action: 'complete', reason: 'target_touched' };
  if (!(mark > 0)) return { action: 'wait', ...keep };

  const worst = keep.worstSinceExit === null
    ? mark
    : state.side === 'BUY' ? Math.min(keep.worstSinceExit, mark) : Math.max(keep.worstSinceExit, mark);
  const belowExit = lossGuardBelowExit(state.side, mark, state.exitPrice);
  // A fall back below X after a profit book returns the cycle to the usual "back past X" rule.
  const reentryLevel = belowExit || !(keep.reentryLevel && keep.reentryLevel > 0) ? null : keep.reentryLevel;
  const level = reentryLevel ?? state.exitPrice;
  const delayMs = settings.reEntryDelaySec * 1000;
  const exitedAt = toDate(state.exitedAt) ?? now;
  const exitDelayDone = now.getTime() - exitedAt.getTime() >= delayMs;

  const back = state.side === 'BUY' ? mark > level : mark < level;
  if (back) {
    const since = keep.backSince ?? now;
    if (now.getTime() - since.getTime() >= delayMs && exitDelayDone) return { action: 'reenter', ai: false };
    return { action: 'wait', backSince: since, reentryLevel, worstSinceExit: worst };
  }

  if (settings.aiReentry && belowExit && exitDelayDone && aiScore !== null && Number.isFinite(aiScore)) {
    const minScore = settings.aiReentryMinScore ?? LOSS_GUARD_DEFAULTS.aiReentryMinScore;
    const agrees = state.side === 'BUY' ? aiScore >= minScore : aiScore <= -minScore;
    const bounced = state.side === 'BUY'
      ? mark - worst >= lossGuardNudge(state.symbol) - 1e-9
      : worst - mark >= lossGuardNudge(state.symbol) - 1e-9;
    if (agrees && bounced) {
      const slPts = settings.aiReentrySlPoints ?? LOSS_GUARD_DEFAULTS.aiReentrySlPoints;
      const raw = state.side === 'BUY' ? mark - slPts : mark + slPts;
      const grid = state.symbol ? lossGuardPipSize(state.symbol) : null;
      return { action: 'reenter', ai: true, stopLoss: grid ? roundTo(raw, grid) : raw, score: aiScore };
    }
  }
  return { action: 'wait', backSince: null, reentryLevel, worstSinceExit: worst };
}

/**
 * A re-entry trade (profit protection on): book once the price gives back `retracePct` of its move from the
 * re-entry price, while still in profit. No minimum move beyond the nudge. `bookedPeak` stops a second book
 * at the same peak.
 */
export function lossGuardReentryShouldBook(input: {
  side: 'BUY' | 'SELL';
  symbol?: string;
  entryPrice: number;
  peak: number;
  mark: number;
  retracePct: number;
  bookedPeak?: number | null;
}): boolean {
  const { side, entryPrice, peak, mark } = input;
  if (!(entryPrice > 0) || !(peak > 0) || !(mark > 0)) return false;
  const gained = side === 'BUY' ? peak - entryPrice : entryPrice - peak;
  if (gained + 1e-9 < lossGuardNudge(input.symbol)) return false;
  const booked = input.bookedPeak;
  if (booked && booked > 0 && (side === 'BUY' ? booked >= peak - 1e-9 : booked <= peak + 1e-9)) return false;
  const retrace = Math.min(99, Math.max(1, Math.round(input.retracePct))) / 100;
  const level = side === 'BUY' ? entryPrice + gained * (1 - retrace) : entryPrice - gained * (1 - retrace);
  return side === 'BUY' ? mark <= level && mark > entryPrice : mark >= level && mark < entryPrice;
}

/** Lots to close on a re-entry book: 0 means close in full (0.01 lot cannot be split). */
export function lossGuardReentryBookVolume(openLots: number, bookPct: number): number {
  if (!(openLots > 0.0100001)) return 0;
  const pct = Math.min(99, Math.max(1, Math.round(bookPct))) / 100;
  const slice = Math.round(openLots * pct * 100) / 100;
  if (slice < 0.01 || slice >= openLots - 0.000_5) return 0;
  return slice;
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
