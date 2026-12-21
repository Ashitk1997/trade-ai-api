import { findStrategy } from '../strategy/strategy.registry';
import { heldByOrders } from './live-orders.service';
import { Trade } from './schemas';

type TradeRow = Trade & { _id: unknown; updatedAt?: Date; createdAt?: Date };

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Profit or loss of an open trade now, in rupees and option points, before brokerage: the part still held at the
 * engine's last option price (`lastPrice`), plus the half sold at TP1. Undefined before the option has a price.
 * Same sum as the live daily loss limit.
 */
export function openTradePnl(trade: Trade): { held: number; points: number; pnl: number } | undefined {
  if (trade.entryPrice === undefined || trade.lastPrice === undefined) return undefined;
  const sold = trade.target1Quantity ?? 0;
  const held = trade.mode === 'LIVE' ? heldByOrders(trade) : (trade.quantity ?? 0) - sold;
  const booked = trade.target1Price === undefined ? 0 : (trade.target1Price - trade.entryPrice) * sold;
  return {
    held,
    points: round2(trade.lastPrice - trade.entryPrice),
    pnl: round2((trade.lastPrice - trade.entryPrice) * held + booked),
  };
}

export type PositionSide = 'PROFIT' | 'LOSS';

/** Whether an open trade is in profit or in loss now; undefined at exactly 0, without a price, or already closing. */
export function positionSide(trade: Trade): PositionSide | undefined {
  if (trade.status !== 'OPEN' || trade.exitRequested) return undefined;
  const now = openTradePnl(trade);
  if (!now || now.pnl === 0) return undefined;
  return now.pnl > 0 ? 'PROFIT' : 'LOSS';
}

const contract = (trade: Trade) => (trade.strike !== undefined && trade.optionType
  ? `${trade.underlying} ${trade.strike} ${trade.optionType}`
  : trade.optionSymbol ?? trade.underlying);

/** One open trade for the Positions page. */
export function positionView(trade: TradeRow) {
  const now = openTradePnl(trade);
  return {
    id: String(trade._id),
    mode: trade.mode,
    strategyId: trade.strategyId,
    strategyName: findStrategy(trade.strategyId)?.name ?? trade.strategyId,
    underlying: trade.underlying,
    timeframe: trade.timeframe,
    side: trade.side,
    contract: contract(trade),
    expiry: trade.expiry,
    lots: trade.lots,
    quantity: now?.held ?? trade.quantity,
    entryPrice: trade.entryPrice,
    lastPrice: trade.lastPrice,
    points: now?.points,
    pnl: now?.pnl,
    spotEntry: trade.spotAtEntry ?? trade.spotEntry,
    spotStop: trade.trailStop ?? trade.spotStop,
    spotTarget1: trade.spotTarget1,
    spotTarget: trade.spotTarget,
    lastSpot: trade.lastSpot,
    target1Done: trade.target1Done,
    entryAt: trade.entryAt,
    closing: trade.exitRequested || trade.liveStep === 'EXITING',
    liveError: trade.liveError || undefined,
    updatedAt: trade.updatedAt,
  };
}

/** A setup not bought yet: shown on the page, never closed by the buttons. */
export function waitingView(trade: TradeRow) {
  return {
    id: String(trade._id),
    mode: trade.mode,
    strategyId: trade.strategyId,
    strategyName: findStrategy(trade.strategyId)?.name ?? trade.strategyId,
    underlying: trade.underlying,
    timeframe: trade.timeframe,
    side: trade.side,
    entryType: trade.entryType,
    spotEntry: trade.spotEntry,
    spotStop: trade.spotStop,
    spotTarget: trade.spotTarget,
    lots: trade.lots,
    createdAt: trade.createdAt,
  };
}
