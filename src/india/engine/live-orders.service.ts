import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  BrokerAdapter, BrokerAuthError, BrokerCredentials, canTradeLive, InstrumentRef, OrderRejectedError, priceKey, Underlying,
} from '../broker/broker.types';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock } from '../market/session';
import { soldAfterParts } from './part-exits';
import { decideExit, decideWaiting, firstTargetReached, nextTrailStop } from './rules';
import {
  BrokerAccountDocument, ExitReason, LiveOrder, LiveOrderRole, LiveOrderStatus, Trade, TradeDocument,
} from './schemas';

/** Seconds an entry order may wait for a fill before it is cancelled. */
const ENTRY_WAIT_S = 15;
/**
 * Buy orders sent for one setup: one that is not filled, or never reached the broker, is followed by another at the
 * new price while the setup is still valid. Never while an earlier one could still fill.
 */
export const ENTRY_TRIES = 3;
/** Seconds an exit order may wait before it is cancelled and sent again at the new price. */
const EXIT_WAIT_S = 8;
/** How often the broker stop is checked while the option is held. */
const STOP_CHECK_S = 30;
/** An order the broker still does not know after this was never received. */
const LOST_AFTER_S = 30;
/** Wait after a refused sell before trying again, and after a refused stop. */
const SELL_RETRY_S = 5;
const STOP_RETRY_S = 60;
/** The range moves with the price: one named longer ago is not used any more. */
const RANGE_VALID_S = 60;
/** Limit prices: a buy up to 2% above the last price, a sell down to 3% below. They fill at once like market orders. */
const ENTRY_SLIPPAGE = 0.02;
const EXIT_SLIPPAGE = 0.03;
/** Option prices move in steps of 5 paise. */
export const TICK = 0.05;

const FINAL: ReadonlySet<LiveOrderStatus> = new Set(['FILLED', 'CANCELLED', 'REJECTED', 'LOST']);
const SELLS: ReadonlySet<LiveOrderRole> = new Set(['STOP', 'T1', 'EXIT']);
const round2 = (value: number) => Math.round(value * 100) / 100;
/** An answer that says no: only a timeout or "too many requests" is worth another try. */
const saysNo = (message: string) => /HTTP 4(?!08|29)\d\d/.test(message);
/** One letter per role in the order tag. */
const TAG_LETTER: Record<LiveOrderRole, string> = { ENTRY: 'B', STOP: 'S', T1: 'H', EXIT: 'X' };

/** A price on the 5-paise grid, rounded up or down, never below one tick. */
export function toTick(price: number, direction: 'up' | 'down'): number {
  const steps = price / TICK;
  const rounded = (direction === 'up' ? Math.ceil(steps - 1e-9) : Math.floor(steps + 1e-9)) * TICK;
  return Math.max(TICK, round2(rounded));
}

/** The prices the broker takes now, when it refused an order for its price ("Price Should Be In Range 25.12 - 37.68"). */
export function priceRange(message: string | undefined): { low: number; high: number } | undefined {
  const found = /out of range/i.test(message ?? '') ? message!.match(/range\s+(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/i) : null;
  const [low, high] = [Number(found?.[1]), Number(found?.[2])];
  return low > 0 && high >= low ? { low, high } : undefined;
}

/** `price` moved into the range, on the 5-paise grid. */
export function intoRange(price: number, range: { low: number; high: number } | undefined): number {
  if (!range) return price;
  if (price < range.low) return toTick(range.low, 'up');
  return price > range.high ? toTick(range.high, 'down') : price;
}

/**
 * The broker stop: a safety net for when this server cannot sell, not the strategy's stop (that is an index level and
 * the engine sells there). An at-the-money option moves about half as much as the index, so a fall of the index risk in
 * rupees is about twice the loss the strategy expects.
 */
export function brokerStop(entryPrice: number, riskPoints: number) {
  const trigger = toTick(Math.max(TICK, entryPrice - riskPoints), 'down');
  const price = toTick(Math.max(TICK, trigger - Math.max(trigger * 0.2, 1)), 'down');
  return { trigger, price };
}

const ofRole = (trade: Pick<Trade, 'orders'>, ...roles: LiveOrderRole[]) =>
  (trade.orders ?? []).filter((order) => roles.includes(order.role));
const lastOf = (trade: Pick<Trade, 'orders'>, ...roles: LiveOrderRole[]) => ofRole(trade, ...roles).at(-1);
const working = (trade: Pick<Trade, 'orders'>, ...roles: LiveOrderRole[]) =>
  ofRole(trade, ...roles).find((order) => !FINAL.has(order.status));
const filledQty = (orders: LiveOrder[]) => orders.reduce((sum, order) => sum + order.filled, 0);
const filledValue = (orders: LiveOrder[]) => orders.reduce((sum, order) => sum + order.filled * order.averagePrice, 0);

/** Bought minus sold, from the fills of this trade's own orders. */
export function heldByOrders(trade: Pick<Trade, 'orders'>): number {
  return filledQty(ofRole(trade, 'ENTRY')) - filledQty((trade.orders ?? []).filter((order) => SELLS.has(order.role)));
}

/** Rupees on the quantity sold so far, from the real fill prices. */
export function livePnl(trade: Pick<Trade, 'orders'>): number {
  const bought = ofRole(trade, 'ENTRY');
  const sold = (trade.orders ?? []).filter((order) => SELLS.has(order.role));
  const buyQty = filledQty(bought);
  if (!buyQty) return 0;
  return round2(filledValue(sold) - (filledValue(bought) / buyQty) * filledQty(sold));
}

export interface LiveContext {
  account: BrokerAccountDocument;
  broker: BrokerAdapter;
  credentials: BrokerCredentials;
  now: number;
  planAllowed: boolean | null;
  /** Deployments that are switched on. */
  enabled: Set<string>;
  /** May this user place live orders now (INDIA_LIVE and plan). */
  liveAllowed: boolean;
  /** The daily loss limit was reached today. */
  halted: boolean;
}

/**
 * Live trades: the same decisions as paper trading, made with real orders. Every order is saved before it is sent and
 * carries our tag, so after a restart it is found again, never sent twice. Nothing is ever sold beyond what the broker
 * shows held, so a mistake can close a position but never open a short one.
 */
@Injectable()
export class LiveOrdersService {
  private readonly logger = new Logger(LiveOrdersService.name);

  constructor(@InjectModel(Trade.name, INDIA_CONNECTION) private readonly trades: Model<Trade>) {}

  /** One step for one live trade. `spot` is the index price, `price` the option's last price when held. */
  async manage(trade: TradeDocument, spot: number | undefined, price: number | undefined, ctx: LiveContext): Promise<void> {
    try {
      if (trade.status === 'WAITING' && !trade.liveStep) await this.waiting(trade, spot, ctx);
      else if (trade.liveStep === 'ENTERING') await this.entering(trade, ctx);
      else if (trade.liveStep === 'HOLDING') await this.holding(trade, spot, price, ctx);
      else if (trade.liveStep === 'EXITING') await this.exiting(trade, price, ctx);
    } catch (error) {
      if (error instanceof BrokerAuthError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Live trade ${String(trade._id)}: ${message}`);
      await this.trades.updateOne({ _id: trade._id }, { $set: { liveError: message.slice(0, 300) } }).exec();
    }
  }

  /** Why a live setup may not be bought now, or null. */
  blocked(trade: Pick<Trade, 'lots'>, ctx: LiveContext): string | null {
    if (!ctx.liveAllowed) return 'Live trading is not open for this account.';
    if (!canTradeLive(ctx.broker)) return `${ctx.broker.name} cannot place live orders here.`;
    if (ctx.account.tokenExpiresAt.getTime() <= ctx.now * 1000) return `The ${ctx.broker.name} login has ended: log in again.`;
    if (ctx.halted) return 'The daily loss limit was reached: no live trade until tomorrow.';
    if (trade.lots > ctx.account.liveMaxLots) {
      return `${trade.lots} lots is above your live limit of ${ctx.account.liveMaxLots} lots.`;
    }
    return null;
  }

  private async waiting(trade: TradeDocument, spot: number | undefined, ctx: LiveContext) {
    const decision = ctx.planAllowed === false ? 'PLAN_ENDED'
      : ctx.enabled.has(trade.deploymentId) ? decideWaiting(this.levels(trade), spot, ctx.now) : 'STOPPED';
    if (decision === 'WAIT' || (decision === 'ENTER' && !ctx.planAllowed)) return;
    const tries = ofRole(trade, 'ENTRY').length;
    if (tries && decision !== 'ENTER' && decision !== 'PLAN_ENDED' && decision !== 'STOPPED') {
      return this.cancelSetup(trade, 'NOT_FILLED', `Not bought: ${tries} ${tries === 1 ? 'order was' : 'orders were'} sent without a fill, then the setup was no longer valid.`);
    }
    if (decision !== 'ENTER') return this.cancelSetup(trade, decision);
    const problem = this.blocked(trade, ctx);
    if (problem) return this.cancelSetup(trade, 'LIVE_BLOCKED', problem);
    const option = await ctx.broker.atmOption(
      trade.underlying as Underlying, spot!, trade.side === 'BUY' ? 'CE' : 'PE', istClock(ctx.now).day,
    );
    const last = (await ctx.broker.prices(ctx.credentials, [option])).get(priceKey(option));
    if (last === undefined) return;
    const quantity = trade.lots * option.lotSize;
    const range = this.rangeOf(lastOf(trade, 'ENTRY'), ctx, option.id);
    const order = {
      ...this.newOrder(trade, ctx, 'ENTRY', 'BUY', quantity, intoRange(toTick(last * (1 + ENTRY_SLIPPAGE), 'up'), range)), optionId: option.id,
    };
    const moved = await this.trades.updateOne({ _id: trade._id, status: 'WAITING', liveStep: { $exists: false } }, {
      $set: {
        liveStep: 'ENTERING',
        optionSegment: option.segment, optionId: option.id, optionSymbol: option.symbol, optionType: option.optionType,
        strike: option.strike, expiry: option.expiry, lotSize: option.lotSize, quantity,
        spotAtEntry: spot, lastSpot: spot, riskPoints: round2(Math.abs(trade.spotEntry - trade.spotStop)), liveError: '',
      },
      $push: { orders: order },
    }).exec();
    if (moved.modifiedCount) await this.send(trade, order, option, ctx);
  }

  private async entering(trade: TradeDocument, ctx: LiveContext) {
    const order = await this.sync(trade, lastOf(trade, 'ENTRY')!, ctx);
    // Filled, or cancelled after part of it was bought: the part bought is held.
    if (order.filled > 0 && FINAL.has(order.status)) return this.hold(trade, order, ctx);
    if (FINAL.has(order.status)) {
      if (await this.tryAgain(trade, order)) return;
      const tries = ofRole(trade, 'ENTRY').length;
      if (tries >= ENTRY_TRIES && order.status === 'CANCELLED') {
        return this.cancelSetup(trade, 'NOT_FILLED', `Not bought: ${tries} orders were sent and none was filled, the price moved away.`);
      }
      const reason = order.status === 'CANCELLED' ? 'NOT_FILLED' : 'ORDER_REJECTED';
      return this.cancelSetup(trade, reason, order.message || (order.status === 'LOST' ? 'The broker did not receive the order.' : undefined));
    }
    const late = this.age(order.sentAt, ctx) > ENTRY_WAIT_S || trade.exitRequested;
    if (late && order.orderId && !order.cancelAsked) await this.askCancel(trade, order, ctx);
  }

  /** A setup bought at once (MARKET) is, for another try, treated like a breakout: only beyond its entry, never chased. */
  private levels(trade: TradeDocument): Trade {
    if (trade.entryType !== 'MARKET' || !ofRole(trade, 'ENTRY').length) return trade;
    return { ...trade.toObject(), entryType: 'STOP' };
  }

  /**
   * After a buy order that ended without a fill: back to waiting, so the same rules as before decide whether it is still
   * bought. Not when the broker refused it (other than for its price), when it was cancelled in the broker's own app, or when the user stopped it.
   */
  private async tryAgain(trade: TradeDocument, order: LiveOrder): Promise<boolean> {
    const tries = ofRole(trade, 'ENTRY').length;
    const unfilled = order.status === 'CANCELLED' && order.cancelAsked;
    const unsent = order.status === 'LOST' && !order.noRetry;
    const outOfRange = order.status !== 'CANCELLED' && priceRange(order.message) !== undefined;
    if (trade.exitRequested || tries >= ENTRY_TRIES || !(unfilled || unsent || outOfRange)) return false;
    const why = outOfRange ? `was refused for its price of ₹${order.price}` : unfilled ? `was not filled at ₹${order.price}` : `did not reach the broker${order.message ? ` (${order.message})` : ''}`;
    // exitRequested may have been set since this trade was read: then nothing changes here and the next pass ends it.
    await this.trades.updateOne({ _id: trade._id, liveStep: 'ENTERING', exitRequested: { $ne: true } }, {
      $set: { liveError: `Order ${tries} of ${ENTRY_TRIES} ${why}. Another is sent while the setup is valid.`.slice(0, 300) },
      $unset: {
        liveStep: 1, optionSegment: 1, optionId: 1, optionSymbol: 1, optionType: 1, strike: 1, expiry: 1, lotSize: 1, quantity: 1,
        spotAtEntry: 1, riskPoints: 1,
      },
    }).exec();
    return true;
  }

  private async hold(trade: TradeDocument, entry: LiveOrder, ctx: LiveContext) {
    await this.trades.updateOne({ _id: trade._id, liveStep: 'ENTERING' }, {
      $set: {
        status: 'OPEN', liveStep: 'HOLDING', entryPrice: entry.averagePrice, lastPrice: entry.averagePrice, premiumHigh: entry.averagePrice,
        quantity: entry.filled, openQuantity: entry.filled, entryAt: new Date(ctx.now * 1000), liveError: '',
      },
    }).exec();
  }

  private async holding(trade: TradeDocument, spot: number | undefined, price: number | undefined, ctx: LiveContext) {
    if (trade.tradingDay !== istClock(ctx.now).day) {
      // Dhan squares off intraday positions itself at the end of the day. Selling now could open a short position.
      return this.close(trade, 'LATE_SQUARE_OFF', 'Still open at the end of the day: check the position in Dhan.', ctx);
    }
    if (!(await this.keepStop(trade, ctx))) return;
    if (price === undefined) return;
    const reason: ExitReason | null = ctx.halted ? 'DAILY_LOSS_LIMIT' : decideExit(trade, spot, ctx.now);
    if (reason) return this.startExit(trade, reason, heldByOrders(trade));
    const lot = trade.lotSize ?? trade.quantity! / trade.lots;
    const due = soldAfterParts(trade.quantity!, lot, trade.partsDue?.length ?? 0);
    if (due > filledQty(ofRole(trade, 'T1'))) return this.startExit(trade, 'PART', due);
    if (firstTargetReached(trade, spot)) {
      const half = Math.floor(heldByOrders(trade) / lot / 2) * lot;
      if (half > 0) return this.startExit(trade, 'T1', half);
      // One lot cannot be halved: the stop still moves to the entry, nothing is sold.
      await this.trades.updateOne({ _id: trade._id, target1Done: false }, { $set: { target1Done: true, target1At: new Date(ctx.now * 1000) } }).exec();
      return;
    }
    const trailStop = nextTrailStop(trade, spot);
    const spotMoved = spot !== undefined && spot !== trade.lastSpot;
    if (price !== trade.lastPrice || trailStop !== undefined || spotMoved) {
      await this.trades.updateOne({ _id: trade._id, liveStep: 'HOLDING' }, {
        $set: { lastPrice: price, ...(spotMoved ? { lastSpot: spot } : {}), ...(trailStop === undefined ? {} : { trailStop }) },
        $max: { premiumHigh: price },
      }).exec();
    }
  }

  /**
   * Keeps a stop order at the broker for the quantity held, and checks it now and then. False when the trade ended
   * here (the broker stop was hit, or the position was closed in the broker's own app).
   */
  private async keepStop(trade: TradeDocument, ctx: LiveContext): Promise<boolean> {
    const held = heldByOrders(trade);
    const stop = working(trade, 'STOP');
    if (stop) {
      if (this.age(stop.checkedAt ?? stop.sentAt, ctx) < STOP_CHECK_S) return true;
      const now = await this.sync(trade, stop, ctx);
      if (now.status === 'FILLED') {
        await this.close(trade, 'BROKER_STOP', undefined, ctx);
        return false;
      }
      if (FINAL.has(now.status)) return true; // placed again on the next pass
      if (await this.brokerHolds(trade, ctx) <= 0) {
        await this.askCancel(trade, now, ctx);
        await this.close(trade, 'NO_POSITION', 'The broker shows no position: it was closed outside this app.', ctx);
        return false;
      }
      return true;
    }
    const last = lastOf(trade, 'STOP');
    if (last?.status === 'FILLED') {
      await this.close(trade, 'BROKER_STOP', undefined, ctx);
      return false;
    }
    if (held <= 0) return true;
    const stopAt = brokerStop(trade.entryPrice!, trade.riskPoints ?? 0);
    const { trigger } = stopAt;
    // Refused for its limit price: at once again with the lowest one allowed. The trigger never moves, or the broker would
    // sell before the strategy's own SL; when even that is too low, the engine sells at the SL and this is tried again later.
    const range = this.rangeOf(last, ctx);
    const price = intoRange(stopAt.price, range);
    const recent = ofRole(trade, 'STOP').filter((one) => this.age(one.sentAt, ctx) < STOP_RETRY_S).length;
    const fits = range !== undefined && price !== last?.price && price <= trigger && recent < 3;
    if (last && last.status !== 'CANCELLED' && !fits && this.age(last.sentAt, ctx) < STOP_RETRY_S) return true;
    const order = this.newOrder(trade, ctx, 'STOP', 'SELL', held, price <= trigger ? price : stopAt.price, trigger);
    const saved = await this.trades.updateOne(
      { _id: trade._id, liveStep: 'HOLDING', 'orders.tag': { $ne: order.tag } }, { $push: { orders: order } },
    ).exec();
    if (saved.modifiedCount) await this.send(trade, order, this.optionRef(trade), ctx);
    return true;
  }

  private async startExit(trade: TradeDocument, reason: ExitReason | 'T1' | 'PART', quantity: number) {
    await this.trades.updateOne({ _id: trade._id, liveStep: 'HOLDING' }, {
      $set: { liveStep: 'EXITING', pendingExit: reason, exitQuantity: quantity },
    }).exec();
  }

  private async exiting(trade: TradeDocument, price: number | undefined, ctx: LiveContext) {
    const reason = trade.pendingExit ?? 'MANUAL';
    // 1. The broker stop goes first, or it could sell the same options again.
    const stop = working(trade, 'STOP');
    if (stop) {
      const now = await this.sync(trade, stop, ctx);
      if (now.status === 'FILLED') return this.close(trade, 'BROKER_STOP', undefined, ctx);
      if (!FINAL.has(now.status)) {
        if (!now.cancelAsked) await this.askCancel(trade, now, ctx);
        return;
      }
    }
    const held = heldByOrders(trade);
    // Parts never sell everything, so then the broker stop sold the rest.
    if (held <= 0) return this.close(trade, reason === 'T1' ? 'TARGET' : reason === 'PART' ? 'BROKER_STOP' : reason as ExitReason, undefined, ctx);
    const role: LiveOrderRole = reason === 'T1' || reason === 'PART' ? 'T1' : 'EXIT';
    const remaining = role === 'T1' ? Math.min(held, trade.exitQuantity! - filledQty(ofRole(trade, 'T1'))) : held;
    if (remaining <= 0) return reason === 'PART' ? this.finishPart(trade, ctx) : this.finishFirstTarget(trade, ctx);
    // 2. A sell already working: wait, and send it again at the new price when it is slow.
    const sell = working(trade, role);
    if (sell) {
      const now = await this.sync(trade, sell, ctx);
      if (!FINAL.has(now.status) && !now.cancelAsked && now.orderId && this.age(now.sentAt, ctx) > EXIT_WAIT_S) {
        await this.askCancel(trade, now, ctx);
      }
      return;
    }
    const last = lastOf(trade, role);
    const range = this.rangeOf(last, ctx);
    if (last && !range && (last.status === 'REJECTED' || last.status === 'LOST') && this.age(last.sentAt, ctx) < SELL_RETRY_S) return;
    if (price === undefined) return;
    // 3. Never sell more than the broker shows held.
    const atBroker = await this.brokerHolds(trade, ctx);
    if (atBroker <= 0) {
      return this.close(trade, 'NO_POSITION', 'The broker shows no position: it was closed outside this app.', ctx);
    }
    const order = this.newOrder(trade, ctx, role, 'SELL', Math.min(remaining, atBroker), intoRange(toTick(price * (1 - EXIT_SLIPPAGE), 'down'), range));
    const saved = await this.trades.updateOne(
      { _id: trade._id, liveStep: 'EXITING', 'orders.tag': { $ne: order.tag } }, { $push: { orders: order } },
    ).exec();
    if (saved.modifiedCount) await this.send(trade, order, this.optionRef(trade), ctx);
  }

  /** Half sold: the stop moves to the entry (index), and a new broker stop is placed for the rest. */
  private async finishFirstTarget(trade: TradeDocument, ctx: LiveContext) {
    const sold = ofRole(trade, 'T1');
    const quantity = filledQty(sold);
    await this.trades.updateOne({ _id: trade._id, liveStep: 'EXITING' }, {
      $set: {
        liveStep: 'HOLDING', target1Done: true, target1At: new Date(ctx.now * 1000), target1Quantity: quantity,
        target1Price: round2(filledValue(sold) / quantity), openQuantity: heldByOrders(trade),
      },
      $unset: { pendingExit: 1, exitQuantity: 1 },
    }).exec();
  }

  /** One or more parts sold: the stop stays where it is, and a new broker stop is placed for the rest. */
  private async finishPart(trade: TradeDocument, ctx: LiveContext) {
    const sold = ofRole(trade, 'T1');
    const quantity = filledQty(sold);
    const value = filledValue(sold);
    const before = trade.partSales ?? [];
    const soldBefore = before.reduce((sum, sale) => sum + sale.quantity, 0);
    const valueBefore = before.reduce((sum, sale) => sum + sale.quantity * sale.price, 0);
    const lot = trade.lotSize ?? trade.quantity! / trade.lots;
    const price = round2((value - valueBefore) / (quantity - soldBefore));
    const at = new Date(ctx.now * 1000);
    const added = (trade.partsDue ?? []).flatMap((part, i) => {
      const upTo = soldAfterParts(trade.quantity!, lot, i + 1);
      const own = upTo - soldAfterParts(trade.quantity!, lot, i);
      return own > 0 && upTo > soldBefore && upTo <= quantity ? [{ part, at, quantity: own, price }] : [];
    });
    await this.trades.updateOne({ _id: trade._id, liveStep: 'EXITING' }, {
      $set: {
        liveStep: 'HOLDING', partSales: [...before, ...added], target1Quantity: quantity, target1Price: round2(value / quantity),
        openQuantity: heldByOrders(trade),
      },
      $unset: { pendingExit: 1, exitQuantity: 1 },
    }).exec();
  }

  /**
   * Ends the trade with the real fill prices. The profit is left empty when part of the position was not sold by
   * this app (closed in the broker's app, or squared off by the broker), because it is not known.
   */
  private async close(trade: TradeDocument, reason: ExitReason, liveError: string | undefined, ctx: LiveContext) {
    const sold = (trade.orders ?? []).filter((order) => SELLS.has(order.role) && order.role !== 'T1');
    const qty = filledQty(sold);
    const held = heldByOrders(trade);
    await this.trades.updateOne({ _id: trade._id, status: 'OPEN' }, {
      $set: {
        status: 'CLOSED', exitReason: reason, exitAt: new Date(ctx.now * 1000), openQuantity: held,
        ...(held === 0 ? { pnl: livePnl(trade) } : {}),
        ...(qty ? { exitPrice: round2(filledValue(sold) / qty) } : {}),
        ...(trade.lastSpot === undefined ? {} : { spotAtExit: trade.lastSpot }),
        ...(liveError ? { liveError } : {}),
      },
      $unset: { liveStep: 1, pendingExit: 1, exitQuantity: 1 },
    }).exec();
  }

  private async cancelSetup(trade: TradeDocument, reason: ExitReason, liveError?: string) {
    await this.trades.updateOne({ _id: trade._id, status: 'WAITING' }, {
      $set: { status: 'CANCELLED', exitReason: reason, ...(liveError ? { liveError } : {}) },
      $unset: { liveStep: 1 },
    }).exec();
  }

  private newOrder(
    trade: TradeDocument, ctx: LiveContext, role: LiveOrderRole, side: 'BUY' | 'SELL', quantity: number, price: number,
    trigger?: number,
  ): LiveOrder {
    const n = ofRole(trade, role).length + 1;
    return {
      role, side, quantity, price, ...(trigger === undefined ? {} : { trigger }),
      // Our id at the broker: the last 16 hex digits of the trade (unique), a letter for the role and a count,
      // letters and digits only, within the 20 characters Zerodha and Angel One allow.
      tag: `${String(trade._id).slice(-16)}${TAG_LETTER[role]}${n}`,
      status: 'SENDING', filled: 0, averagePrice: 0, sentAt: new Date(ctx.now * 1000),
    };
  }

  private async send(trade: TradeDocument, order: LiveOrder, ref: InstrumentRef, ctx: LiveContext) {
    try {
      const orderId = await ctx.broker.placeOrder!(ctx.credentials, {
        ref, side: order.side, quantity: order.quantity, price: order.price, tag: order.tag,
        type: order.trigger === undefined ? 'LIMIT' : 'STOP_LIMIT', ...(order.trigger === undefined ? {} : { trigger: order.trigger }),
      });
      await this.setOrder(trade, order.tag, { orderId, status: 'OPEN' });
      // The broker takes orders again: an older problem is over.
      await this.trades.updateOne({ _id: trade._id }, { $set: { liveError: '' } }).exec();
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      // Kept with the order: when the broker turns out not to have it, this is the reason to show.
      if (!(error instanceof OrderRejectedError)) {
        await this.setOrder(trade, order.tag, { message, ...(error instanceof BrokerAuthError || saysNo(message) ? { noRetry: true } : {}) });
      }
      if (error instanceof BrokerAuthError) throw error;
      // Refused: certainly not placed. Otherwise unknown: it is looked up by its tag on the next pass.
      if (error instanceof OrderRejectedError) await this.setOrder(trade, order.tag, { status: 'REJECTED', message });
      const shown = order.role === 'STOP' && priceRange(message)
        ? `${message} The app itself still sells at the SL; the stop order at the broker is tried again.` : message;
      await this.trades.updateOne({ _id: trade._id }, { $set: { liveError: shown } }).exec();
    }
  }

  /** Asks the broker about an order that is not final yet, and saves what it says. */
  private async sync(trade: TradeDocument, order: LiveOrder, ctx: LiveContext): Promise<LiveOrder> {
    if (FINAL.has(order.status)) return order;
    const state = await ctx.broker.orderState!(ctx.credentials, { orderId: order.orderId, tag: order.tag });
    let next: Partial<LiveOrder>;
    if (!state) {
      const checkedAt = new Date(ctx.now * 1000);
      next = order.orderId || this.age(order.sentAt, ctx) < LOST_AFTER_S ? { checkedAt } : { status: 'LOST', checkedAt };
    } else {
      next = {
        orderId: state.orderId, status: state.status, filled: state.filled, averagePrice: state.averagePrice,
        checkedAt: new Date(ctx.now * 1000), message: state.message,
      };
    }
    await this.setOrder(trade, order.tag, next);
    // The order is part of trade.orders, so the rest of this pass sees the new state.
    Object.assign(order, next);
    return order;
  }

  private async askCancel(trade: TradeDocument, order: LiveOrder, ctx: LiveContext) {
    await this.setOrder(trade, order.tag, { cancelAsked: true });
    order.cancelAsked = true;
    try {
      await ctx.broker.cancelOrder!(ctx.credentials, order.orderId!);
    } catch (error) {
      if (error instanceof BrokerAuthError) throw error;
      // Usually filled in the meantime; the next look at the order tells. If not, it is asked again.
      await this.setOrder(trade, order.tag, { cancelAsked: false });
      this.logger.warn(`Cancel ${order.tag}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async brokerHolds(trade: TradeDocument, ctx: LiveContext): Promise<number> {
    return ctx.broker.heldQuantity!(ctx.credentials, this.optionRef(trade));
  }

  private setOrder(trade: TradeDocument, tag: string, fields: Partial<LiveOrder>) {
    const $set = Object.fromEntries(Object.entries(fields).map(([key, value]) => [`orders.$[o].${key}`, value]));
    return this.trades.updateOne({ _id: trade._id }, { $set }, { arrayFilters: [{ 'o.tag': tag }] }).exec();
  }

  /** The price range the broker named when it refused this order a moment ago. */
  private rangeOf(order: LiveOrder | undefined, ctx: LiveContext, optionId?: string) {
    if (!order || this.age(order.sentAt, ctx) > RANGE_VALID_S || (optionId && order.optionId !== optionId)) return undefined;
    return order.status === 'REJECTED' || order.status === 'LOST' ? priceRange(order.message) : undefined;
  }

  private optionRef(trade: Trade): InstrumentRef {
    return { segment: trade.optionSegment!, id: trade.optionId! };
  }

  private age(at: Date | undefined, ctx: LiveContext): number {
    return at ? ctx.now - new Date(at).getTime() / 1000 : Infinity;
  }
}
