import type { Mt5ExecutionType } from '../brokers/mt5-order-types';
import type { StandardizedTelegramSignal } from './telegram-group-signal.types';

/** Levels used for orders / trail — does not require stored message text. */
export type TelegramSignalTradeLevels = Pick<
  StandardizedTelegramSignal,
  'symbol' | 'direction' | 'entry' | 'targets' | 'stopLoss'
>;

export type TgOrderPlan = {
  orderType: Mt5ExecutionType;
  price?: number;
  pending: boolean;
};

export function resolveSignalEntryPrice(signal: TelegramSignalTradeLevels): number | undefined {
  const { entry } = signal;
  if (entry.type === 'FIXED' && entry.price != null && entry.price > 0) return entry.price;
  if (entry.type === 'ZONE' && entry.low != null && entry.high != null) {
    return (entry.low + entry.high) / 2;
  }
  return undefined;
}

/** Last signal TP for broker order (TP1 only → TP1; TP1+TP2 → TP2; highest TPn wins). */
export function resolveFinalSignalTargetPrice(signal: TelegramSignalTradeLevels): number | undefined {
  const sorted = [...signal.targets].sort((a, b) => a.target - b.target);
  if (sorted.length === 0) return undefined;
  return sorted[sorted.length - 1]?.price;
}

export function resolveBrokerTakeProfit(signal: TelegramSignalTradeLevels): number | undefined {
  return resolveFinalSignalTargetPrice(signal);
}

/** TP1 and TP2 in signal, no TP3 — common 2-target channels. */
export function signalHasOnlyTwoTargets(
  targets: Array<{ target: number; price: number }>,
): boolean {
  const ids = new Set(targets.map((t) => t.target));
  return ids.has(1) && ids.has(2) && !ids.has(3);
}

/**
 * Market when no entry or within tolerance of live quote; else MT5 limit/stop pending.
 */
export function planMt5Order(input: {
  signal: TelegramSignalTradeLevels;
  bid: number;
  ask: number;
  tolerancePoints: number;
}): TgOrderPlan {
  const { signal, bid, ask, tolerancePoints } = input;
  const entry = resolveSignalEntryPrice(signal);
  const tol = Math.max(0, tolerancePoints);

  if (entry === undefined || !Number.isFinite(entry)) {
    return {
      orderType: signal.direction === 'BUY' ? 'MARKET_BUY' : 'MARKET_SELL',
      pending: false,
    };
  }

  if (signal.direction === 'BUY') {
    if (Math.abs(entry - ask) <= tol) {
      return { orderType: 'MARKET_BUY', pending: false };
    }
    if (entry < ask) {
      return { orderType: 'BUY_LIMIT', price: entry, pending: true };
    }
    return { orderType: 'BUY_STOP', price: entry, pending: true };
  }

  if (Math.abs(entry - bid) <= tol) {
    return { orderType: 'MARKET_SELL', pending: false };
  }
  if (entry > bid) {
    return { orderType: 'SELL_LIMIT', price: entry, pending: true };
  }
  return { orderType: 'SELL_STOP', price: entry, pending: true };
}