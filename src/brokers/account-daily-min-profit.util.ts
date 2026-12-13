/**
 * Daily profit lock (account-wide, IST day, every TradeAI source).
 *
 * `dailyMinProfitUsd` is the START: nothing happens until today's P&L (closed + floating) reaches it, so a day
 * in loss is never touched. From then on the lock trails the day's peak P&L:
 *   lock = peak × (100 − givebackPct) / 100, and it only moves up.
 * Profit itself is unlimited. When the P&L falls back to the lock, every open position on the account is
 * closed (winners and losers).
 *
 * With "keep trading after the lock" turned on by the user (off by default), new trades are NEVER refused: the
 * open trades are closed once at the hit, the profit is booked, and the lock re-arms from it at once
 * (peak = booked P&L, lock = booked × (100 − givebackPct) / 100). Re-entries (e.g. after an SL-protection close)
 * keep running. With it off (default), new orders are refused for the rest of the IST day.
 *
 * Start $50, give back 30%: P&L 50 → lock 35; peak 120 → lock 84; P&L back to 84 → close all, book $84;
 * re-armed lock $58.80 straight away; peak 150 → lock 105; back to 105 → close all, book $105, …
 */

export type AccountDailyMinProfitGateState = {
  istDay: string;
  /** Lock armed (today's P&L reached the start amount). */
  minProfitMet: boolean;
  peakPnlUsd?: number;
  lockUsd?: number;
  /** The lock was hit today: everything closed, new orders refused until the next IST day. */
  lockHit?: boolean;
  lockHitAt?: string;
  /** Times the lock closed everything today (keep-trading mode). */
  lockCount?: number;
  /** Today's P&L booked at the last re-arm (keep-trading mode). */
  bankedUsd?: number;
  /** Kept for older clients: same as lockHit. */
  floorGuardActive?: boolean;
  stopReason?: string;
};

export const PROFIT_LOCK_GIVEBACK = { defaultPct: 30, minPct: 5, maxPct: 90 } as const;

/** Keep trading after the lock closes everything: opt-in, only an explicit true turns it on. */
export function profitLockKeepsTrading(value: unknown): boolean {
  return value === true;
}

export function normalizeAccountDailyMinProfitUsd(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100_000, Math.round(n * 100) / 100);
}

/** Legacy band setting from the old floor guard; still stored, no longer used by the lock. */
export function normalizeAccountDailyMinProfitApproachUsd(value: unknown, minProfitUsd: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n === 0) {
    if (minProfitUsd > 0) return Math.min(50, Math.max(5, minProfitUsd * 0.1));
    return 10;
  }
  return Math.min(500, Math.round(n * 100) / 100);
}

/** Share of the day's peak profit that may be given back before everything closes (5–90 %, default 30). */
export function normalizeProfitLockGivebackPct(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return PROFIT_LOCK_GIVEBACK.defaultPct;
  return Math.min(PROFIT_LOCK_GIVEBACK.maxPct, Math.max(PROFIT_LOCK_GIVEBACK.minPct, Math.round(n)));
}

export function profitLockLevel(peakPnlUsd: number, givebackPct: number): number {
  return round2(peakPnlUsd * (1 - normalizeProfitLockGivebackPct(givebackPct) / 100));
}

/** Pure step of the lock. The caller persists `gate` and closes every open position when `shouldCloseAll`. */
export function evaluateDailyProfitLock(input: {
  totalPnlUsd: number;
  startUsd: number;
  givebackPct: number;
  gate: AccountDailyMinProfitGateState;
  /** Close once at the hit, re-arm at once and never refuse new trades (opt-in, default false). */
  keepTrading?: boolean;
  now?: Date;
}): { gate: AccountDailyMinProfitGateState; shouldCloseAll: boolean } {
  const { gate } = input;
  if (!(input.startUsd > 0)) return { gate, shouldCloseAll: false };
  const now = input.now ?? new Date();
  const total = round2(input.totalPnlUsd);

  const keepTrading = profitLockKeepsTrading(input.keepTrading);

  if (gate.lockHit) {
    // Lock-for-the-day mode: keep the account flat (also retries a close that failed on an earlier tick).
    if (!keepTrading) return { gate, shouldCloseAll: true };
    // Locked under the old mode, then keep-trading was turned on: re-arm, close nothing.
    return { gate: rearmProfitLock(gate, total, input.givebackPct, now, false), shouldCloseAll: false };
  }

  const armed = gate.minProfitMet || total >= input.startUsd;
  if (!armed) return { gate, shouldCloseAll: false };

  const peak = round2(Math.max(gate.peakPnlUsd ?? total, total));
  const lock = round2(Math.max(gate.lockUsd ?? 0, profitLockLevel(peak, input.givebackPct)));
  const next: AccountDailyMinProfitGateState = {
    ...gate,
    minProfitMet: true,
    peakPnlUsd: peak,
    lockUsd: lock,
    floorGuardActive: false,
  };

  if (total <= lock) {
    if (keepTrading) {
      return {
        gate: rearmProfitLock({ ...next, lockHitAt: now.toISOString() }, total, input.givebackPct, now, true),
        shouldCloseAll: true,
      };
    }
    return {
      gate: {
        ...next,
        lockHit: true,
        floorGuardActive: true,
        lockHitAt: now.toISOString(),
        stopReason: `Profit lock: today's P&L $${total} fell to the lock $${lock} (peak $${peak}). All trades closed; new trades are off until tomorrow (IST).`,
      },
      shouldCloseAll: true,
    };
  }
  return { gate: next, shouldCloseAll: false };
}

/**
 * Keep-trading mode: book `total` and start a new lock cycle from it. A total at or below 0 (a gap through the
 * lock) disarms instead, so the lock starts again once the day reaches the start amount.
 */
function rearmProfitLock(
  gate: AccountDailyMinProfitGateState,
  total: number,
  givebackPct: number,
  now: Date,
  hit: boolean,
): AccountDailyMinProfitGateState {
  const count = (gate.lockCount ?? 0) + (hit ? 1 : 0);
  const base = { ...gate, lockHit: false, floorGuardActive: false, lockCount: count };
  if (!(total > 0)) {
    return {
      ...base,
      minProfitMet: false,
      peakPnlUsd: undefined,
      lockUsd: undefined,
      stopReason: `Profit lock closed all trades at $${total} (${now.toISOString().slice(11, 16)} UTC). Trading continues; the lock starts again at the start amount.`,
    };
  }
  const lock = profitLockLevel(total, givebackPct);
  return {
    ...base,
    minProfitMet: true,
    peakPnlUsd: total,
    lockUsd: lock,
    bankedUsd: total,
    stopReason: hit
      ? `Profit lock booked $${total} today (${count}×): open trades closed, trading continues; the lock re-armed at $${lock}.`
      : `Profit lock re-armed at $${lock} from today's $${total}; trading continues.`,
  };
}

/** True when the stored gate differs in anything the lock persists. */
export function profitLockGateChanged(a: AccountDailyMinProfitGateState, b: AccountDailyMinProfitGateState): boolean {
  return (
    a.istDay !== b.istDay
    || Boolean(a.minProfitMet) !== Boolean(b.minProfitMet)
    || (a.peakPnlUsd ?? null) !== (b.peakPnlUsd ?? null)
    || (a.lockUsd ?? null) !== (b.lockUsd ?? null)
    || Boolean(a.lockHit) !== Boolean(b.lockHit)
    || Boolean(a.floorGuardActive) !== Boolean(b.floorGuardActive)
    || (a.lockCount ?? 0) !== (b.lockCount ?? 0)
    || (a.bankedUsd ?? null) !== (b.bankedUsd ?? null)
    || a.stopReason !== b.stopReason
  );
}

/** IST calendar day, e.g. "2026-12-13" (same key the lock stores). */
export function istDayKey(now = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Reason to refuse a new order (any source) after today's profit lock was hit; null when orders are fine.
 * Nothing is sent to the broker when this returns a message.
 */
export function profitLockBlocksNewOrder(
  account: {
    dailyMinProfitUsd?: number;
    dailyProfitLockKeepTrading?: boolean;
    dailyMinProfitGate?: { istDay?: string; lockHit?: boolean } | null;
  },
  istDay = istDayKey(),
): string | null {
  if (!(normalizeAccountDailyMinProfitUsd(account.dailyMinProfitUsd) > 0)) return null;
  const gate = account.dailyMinProfitGate;
  // Keep-trading mode never refuses an order.
  if (profitLockKeepsTrading(account.dailyProfitLockKeepTrading)) return null;
  if (!gate || gate.istDay !== istDay || !gate.lockHit) return null;
  return 'Daily profit lock was hit today: all trades were closed to keep the profit, and new trades are off until tomorrow (IST). No order was sent. Set "Profit lock start" to 0 on this account to trade anyway.';
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
