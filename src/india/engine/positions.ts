import { optionCharges } from '../backtest/charges';
import { impliedVolatility, optionPremium } from '../backtest/premium';
import { OptionType, Underlying } from '../broker/broker.types';
import { findStrategy } from '../strategy/strategy.registry';
import { ENTRY_TRIES, heldByOrders } from './live-orders.service';
import { currentStop } from './rules';
import { LiveOrder, PartSale, Trade } from './schemas';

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

/**
 * HIGH: the best option price since the entry (to the exit, or now), its points over the entry and the rupees on the
 * whole quantity bought, as if all of it had been held to that price. Undefined for trades from before it was kept.
 */
export function tradeHigh(trade: Trade): { premiumHigh?: number; highPoints?: number; highPnl?: number } {
  if (trade.premiumHigh === undefined || trade.entryPrice === undefined) return {};
  const premiumHigh = Math.max(trade.premiumHigh, trade.exitPrice ?? trade.lastPrice ?? 0);
  const highPoints = round2(premiumHigh - trade.entryPrice);
  return { premiumHigh, highPoints, highPnl: trade.quantity ? round2(highPoints * trade.quantity) : undefined };
}

/** Rupees paid for the option when it was bought: entry premium × the whole quantity bought, before TP1 sold half. */
export function tradeCapital(trade: Trade): number | undefined {
  if (trade.entryPrice === undefined || !trade.quantity) return undefined;
  return round2(trade.entryPrice * trade.quantity);
}

/**
 * Estimated brokerage and taxes (backtest/charges.ts, today's rates): the buy, the TP1 sale and the last sale. An open
 * trade counts the last sale at its price now, as if sold this moment. Dhan's own charges are not read (free plan).
 */
export function tradeCharges(trade: Trade, exitPrice: number | undefined, held: number): number | undefined {
  if (trade.entryPrice === undefined || !trade.quantity || exitPrice === undefined) return undefined;
  const sold = trade.target1Quantity ?? 0;
  const sales = [
    ...(trade.partSales?.length ? orderValues(trade.partSales)
      : sold && trade.target1Price !== undefined ? [trade.target1Price * sold] : []),
    ...(held > 0 ? [exitPrice * held] : []),
  ];
  return optionCharges(trade.underlying as Underlying, trade.entryPrice * trade.quantity, sales);
}

/** Rupees of each sell order: parts sold together are one order. */
function orderValues(sales: PartSale[]): number[] {
  const orders = new Map<number, number>();
  for (const { at, price, quantity } of sales) {
    const time = new Date(at).getTime();
    orders.set(time, (orders.get(time) ?? 0) + price * quantity);
  }
  return [...orders.values()];
}

/** Parts and lots sold so far and their average price, for strategies with their own exits. */
const partsView = (trade: Trade) => (trade.partSales?.length
  ? {
    partsSold: trade.partSales.length,
    lotsSold: Math.round((trade.target1Quantity ?? 0) / (trade.lotSize ?? trade.quantity! / trade.lots)),
    partsPrice: round2(trade.target1Price ?? 0),
  } : {});

const net = (pnl: number | undefined, charges: number | undefined) => (
  pnl === undefined || charges === undefined ? undefined : round2(pnl - charges));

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

export interface PremiumLevels {
  premiumStop?: number;
  premiumTarget1?: number;
  premiumTarget?: number;
}

/**
 * About what the bought option costs when the index is at the SL and the targets: its price now (else at the entry)
 * gives the volatility, as in the alerts. An estimate, for display only; the index levels decide the exits.
 */
export function premiumLevels(trade: Trade, now = Date.now() / 1000): PremiumLevels {
  if (trade.status !== 'OPEN' || !trade.strike || !trade.optionType || !trade.expiry) return {};
  const spot = trade.lastSpot ?? trade.spotAtEntry;
  const price = trade.lastPrice ?? trade.entryPrice;
  if (!spot || !price) return {};
  const option = { type: trade.optionType as OptionType, strike: trade.strike, expiry: trade.expiry, time: now };
  const volatility = impliedVolatility(option, spot, price);
  const at = (level: number) => optionPremium(option, level, volatility);
  return {
    premiumStop: at(currentStop(trade)),
    ...(trade.spotTarget1 === undefined ? {} : { premiumTarget1: at(trade.spotTarget1) }),
    ...(trade.spotTarget === undefined ? {} : { premiumTarget: at(trade.spotTarget) }),
  };
}

/** Before it is bought: an at-the-money option moves about half as much as the index. */
const ATM_SHARE = 0.5;
function waitingPremiums(trade: Trade, premium?: number): PremiumLevels {
  if (premium === undefined) return {};
  const at = (level: number) => round2(Math.max(0.05, premium + (level - trade.spotEntry) * (trade.side === 'BUY' ? 1 : -1) * ATM_SHARE));
  return { premiumStop: at(trade.spotStop), ...(trade.spotTarget === undefined ? {} : { premiumTarget: at(trade.spotTarget) }) };
}

const ORDER_ROLE: Record<LiveOrder['role'], string> = { ENTRY: 'Buy', STOP: 'Stop loss', T1: 'Part sale', EXIT: 'Sell' };
const ORDER_STATUS: Record<LiveOrder['status'], string> = {
  SENDING: 'sent, no answer yet', OPEN: 'pending', PARTIAL: 'partly filled', FILLED: 'filled', CANCELLED: 'cancelled', REJECTED: 'refused',
  LOST: 'did not reach the broker',
};

/** Live trades: where the last order stands, with the broker's order number to find it there. Undefined on paper. */
export function orderText(trade: Pick<Trade, 'mode' | 'status' | 'liveStep' | 'orders'>, broker: string): string | undefined {
  if (trade.mode !== 'LIVE') return undefined;
  const orders = trade.orders ?? [];
  const order = orders.at(-1);
  if (trade.status === 'WAITING' && !trade.liveStep) {
    return order ? `Waiting in the app. ${orders.length} of ${ENTRY_TRIES} orders sent, none open at ${broker}.`
      : `Waiting in the app, not sent to ${broker} yet. The order goes out when the index reaches the entry.`;
  }
  if (!order) return undefined;
  const tries = order.role === 'ENTRY' && orders.length > 1 ? `, order ${orders.length} of ${ENTRY_TRIES}` : '';
  return `${ORDER_ROLE[order.role]} at ${broker}${tries}: ${ORDER_STATUS[order.status]}, ₹${order.trigger ?? order.price}${order.orderId ? `, no. ${order.orderId}` : ''}`;
}

/** One open trade for the Positions page. */
export function positionView(trade: TradeRow) {
  const now = openTradePnl(trade);
  const charges = now ? tradeCharges(trade, trade.lastPrice, now.held) : undefined;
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
    ...tradeHigh(trade),
    capital: tradeCapital(trade),
    charges,
    netPnl: net(now?.pnl, charges),
    spotEntry: trade.spotAtEntry ?? trade.spotEntry,
    spotStop: trade.trailStop ?? trade.spotStop,
    spotTarget1: trade.spotTarget1,
    spotTarget: trade.spotTarget,
    lastSpot: trade.lastSpot,
    ...premiumLevels(trade),
    target1Done: trade.target1Done,
    target1Quantity: trade.target1Done ? trade.target1Quantity ?? 0 : undefined,
    ...partsView(trade),
    entryAt: trade.entryAt,
    closing: trade.exitRequested || trade.liveStep === 'EXITING',
    liveError: trade.liveError || undefined,
    updatedAt: trade.updatedAt,
  };
}

/** A trade closed today, with what it made after the estimated charges. */
export function closedView(trade: TradeRow) {
  const sold = trade.target1Quantity ?? 0;
  const held = (trade.quantity ?? 0) - sold;
  const charges = tradeCharges(trade, trade.exitPrice, held);
  return {
    id: String(trade._id),
    mode: trade.mode,
    strategyId: trade.strategyId,
    strategyName: findStrategy(trade.strategyId)?.name ?? trade.strategyId,
    underlying: trade.underlying,
    timeframe: trade.timeframe,
    side: trade.side,
    contract: contract(trade),
    lots: trade.lots,
    quantity: trade.quantity,
    entryPrice: trade.entryPrice,
    exitPrice: trade.exitPrice,
    target1Done: trade.target1Done,
    target1Quantity: trade.target1Done ? trade.target1Quantity ?? 0 : undefined,
    target1Price: trade.target1Price,
    ...partsView(trade),
    points: trade.entryPrice === undefined || trade.exitPrice === undefined ? undefined : round2(trade.exitPrice - trade.entryPrice),
    pnl: trade.pnl,
    ...tradeHigh(trade),
    capital: tradeCapital(trade),
    charges,
    netPnl: net(trade.pnl, charges),
    exitReason: trade.exitReason,
    entryAt: trade.entryAt,
    exitAt: trade.exitAt,
  };
}

/**
 * A setup not bought yet: shown on the page, never closed by the buttons. `premium` is the alert engine's estimate of
 * the option price at the entry, when one exists; with the lot size it gives the capital the trade would need.
 */
export function waitingView(trade: TradeRow, premium?: number, lotSize?: number) {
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
    liveError: trade.liveError || undefined,
    premium,
    ...waitingPremiums(trade, premium),
    capital: premium !== undefined && lotSize ? round2(premium * lotSize * trade.lots) : undefined,
    createdAt: trade.createdAt,
  };
}
