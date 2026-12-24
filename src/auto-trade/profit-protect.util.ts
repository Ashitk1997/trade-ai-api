import { priceDifferenceToPips } from '../candlestick-strategies/core/pip-calculation.util';
import { ManagedTradePlan } from './auto-trade-trailing.util';

export function positionCloseMarkPrice(
  side: 'BUY' | 'SELL',
  tick: { bid: number; ask: number },
): number {
  return side === 'BUY' ? tick.bid : tick.ask;
}

/** Raw price move → pips (symbol pip grid). */
export function pricePointsToPips(points: number, symbol = 'XAUUSD'): number {
  return Math.round(priceDifferenceToPips(symbol, points));
}

export function pricePointsToUsd(points: number, volumeLots: number): number {
  return points * (volumeLots / 0.01);
}

export function noteFavorablePrice(plan: ManagedTradePlan, markPrice: number): ManagedTradePlan {
  const current = plan.maxFavorablePrice ?? plan.entryPrice;
  const maxFavorablePrice = plan.side === 'BUY' ? Math.max(current, markPrice) : Math.min(current, markPrice);
  const high = plan.highPrice ?? plan.entryPrice;
  const highPrice = plan.side === 'BUY' ? Math.max(high, maxFavorablePrice) : Math.min(high, maxFavorablePrice);
  return { ...plan, maxFavorablePrice, highPrice };
}

export function favorablePointsFromEntry(plan: ManagedTradePlan): number {
  const peak = plan.maxFavorablePrice;
  if (peak === undefined) return 0;
  return plan.side === 'BUY'
    ? Math.max(0, peak - plan.entryPrice)
    : Math.max(0, plan.entryPrice - peak);
}

function normalizeProfitProtectPct(value: number | undefined, fallback = 50): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(99, Math.max(1, Math.round(value)));
}

/** Floor on the profit side of entry after a retracePct giveback from peak (default 50%). */
export function profitProtectLevel(plan: ManagedTradePlan, retracePct = 50): number | null {
  const retrace = normalizeProfitProtectPct(retracePct) / 100;
  const peak = plan.maxFavorablePrice;
  if (peak === undefined) return null;
  if (plan.side === 'BUY') {
    const gained = peak - plan.entryPrice;
    if (gained <= 0) return null;
    return plan.entryPrice + gained * (1 - retrace);
  }
  const gained = plan.entryPrice - peak;
  if (gained <= 0) return null;
  return plan.entryPrice - gained * (1 - retrace);
}

/** Gate profit-protect on % of initial risk (1R from entry→opening SL), not fixed price points. */
export function resolveProfitProtectMinMfe(
  plan: ManagedTradePlan,
  session: {
    profitProtectMinPoints?: number;
    profitProtectMinRiskPct?: number;
    strategyId?: string;
  },
  _strategyId?: string,
): number {
  const riskPct = normalizeProfitProtectPct(session.profitProtectMinRiskPct, 50);
  const initialRisk = Math.abs(plan.entryPrice - (plan.baselineStopLoss ?? plan.stopLoss));
  if (initialRisk > 0) return (initialRisk * riskPct) / 100;
  const legacyPts = session.profitProtectMinPoints;
  return legacyPts !== undefined && legacyPts > 0 ? legacyPts : 0;
}

/**
 * After MFE >= minFavorablePoints, book when price gives back retracePct of peak move but is still in profit.
 */
export function shouldBookProfitProtect(
  plan: ManagedTradePlan,
  markPrice: number,
  minFavorablePoints = 10,
  retracePct = 50,
): boolean {
  if (minFavorablePoints <= 0) return false;
  const gained = favorablePointsFromEntry(plan);
  if (gained < minFavorablePoints) return false;
  const peak = plan.maxFavorablePrice;
  if (peak === undefined) return false;
  if (plan.profitProtectPeakBooked !== undefined && plan.profitProtectPeakBooked >= peak - 0.000_1) {
    return false;
  }
  const level = profitProtectLevel(plan, retracePct);
  if (level === null) return false;
  if (plan.side === 'BUY') return markPrice < level && markPrice > plan.entryPrice;
  return markPrice > level && markPrice < plan.entryPrice;
}

/** Deeper retrace from peak closes the full open position (after min MFE gate). */
export function shouldFullCloseProfitProtect(
  plan: ManagedTradePlan,
  markPrice: number,
  minFavorablePoints: number,
  bookRetracePct: number,
  fullCloseRetracePct: number,
): boolean {
  if (!(fullCloseRetracePct > 0)) return false;
  const deep = normalizeProfitProtectPct(fullCloseRetracePct);
  const book = normalizeProfitProtectPct(bookRetracePct);
  if (deep <= book) return false;
  const gained = favorablePointsFromEntry(plan);
  if (gained < minFavorablePoints || gained <= 0) return false;
  const level = profitProtectLevel(plan, deep);
  if (level === null) return false;
  if (plan.side === 'BUY') return markPrice <= level && markPrice > plan.entryPrice;
  return markPrice >= level && markPrice < plan.entryPrice;
}

export function partialCloseVolume(openLots: number, bookPct = 50): number {
  if (openLots <= 0) return 0;
  const pct = normalizeProfitProtectPct(bookPct) / 100;
  const slice = Math.round(openLots * pct * 100) / 100;
  if (slice < 0.01) return 0;
  if (slice >= openLots - 0.000_5) return 0;
  return slice;
}

/** @deprecated Use partialCloseVolume(openLots, 50) */
export function halfCloseVolume(openLots: number): number {
  return partialCloseVolume(openLots, 50);
}

export function levelHits(plan: ManagedTradePlan): { tp1Hit: boolean; tp2Hit: boolean } {
  const peak = plan.maxFavorablePrice ?? plan.entryPrice;
  if (plan.side === 'BUY') {
    return { tp1Hit: peak >= plan.takeProfit1, tp2Hit: peak >= plan.takeProfit2 };
  }
  return { tp1Hit: peak <= plan.takeProfit1, tp2Hit: peak <= plan.takeProfit2 };
}

export function classifyBrokerExit(
  plan: ManagedTradePlan,
  exitPrice: number,
): 'SL' | 'TP1' | 'TP2' | 'OTHER' {
  if (plan.side === 'BUY') {
    if (exitPrice <= plan.stopLoss) return 'SL';
    if (exitPrice >= plan.takeProfit2) return 'TP2';
    if (exitPrice >= plan.takeProfit1) return 'TP1';
    return 'OTHER';
  }
  if (exitPrice >= plan.stopLoss) return 'SL';
  if (exitPrice <= plan.takeProfit2) return 'TP2';
  if (exitPrice <= plan.takeProfit1) return 'TP1';
  return 'OTHER';
}

export function signedPoints(side: 'BUY' | 'SELL', entry: number, exit: number): number {
  return side === 'BUY' ? exit - entry : entry - exit;
}
