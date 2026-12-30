import type { BrokerAccountDocument } from '../brokers/broker-account.schema';
import type { BrokerAccountService } from '../brokers/broker-account.service';
import type { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcUnknownOutcomeError } from '../brokers/metarpc.types';
import { normalizeVolume, PD_LIMIT_RECOVERY_WINDOW_SEC } from '../liquidity-sweep-fvg/pd-limit-orders';
import { closedIchimokuBars, ICHIMOKU_LIVE_BARS, roundIchimokuPrice } from '../strategies/ichimoku-cloud.live';
import {
  ICHIMOKU_ID, ichimokuDay, ichimokuEntry, ichimokuExit, ichimokuLines, resolveIchimokuSettings, scanIchimoku,
} from '../strategies/ichimoku-cloud.strategy';
import { brokerServerOffsetSec } from '../strategies/pd-fvg-fib-vp.strategy';
import { inferBarPeriodSeconds } from '../strategies/strategy-bar-timeframe.util';
import { slTrailOn, slTrailReached, slTrailRiskStep } from '../strategies/sl-trail';
import type { PriceBar } from '../strategies/strategy.types';
import { stopTooClose } from '../strategies/shared-exit';
import { partialCloseVolume } from './profit-protect.util';
import type { TradeJournalService } from './trade-journal.service';

/** An entry is late once half of the next candle has passed (never less than a minute). */
const LATE_SHARE = 0.5;
const LATE_MIN_SEC = 60;
/** A position the terminal does not show yet right after the order is not a closed one. */
const SETTLE_SEC = 60;

/** A strategy that enters and exits at a cross, with its SL at the broker. The order code below is the same for all of them. */
export interface CrossEngine {
  strategyId: string;
  name: string;
  /** Part of the MT5 order comment. */
  commentTag: string;
  liveBars: number;
  exitText: string;
  openText: (stopLoss: number) => string;
  /** Why no new trade may be opened here; an open one is still followed. */
  blocked?: (account: BrokerAccountDocument, symbol: string) => string | undefined;
  read: (bars: PriceBar[], params: Record<string, number>) => {
    entry: (i: number) => { side: 'BUY' | 'SELL'; stopLoss: number; skipped?: string } | null;
    exit: (i: number, side: 'BUY' | 'SELL') => boolean;
    note: () => string;
    /** 0 = no limit. */
    maxTradesPerDay: number;
  };
}

export const ICHIMOKU_ENGINE: CrossEngine = {
  strategyId: ICHIMOKU_ID,
  name: 'Ichimoku Cloud',
  commentTag: 'ICH',
  liveBars: ICHIMOKU_LIVE_BARS,
  exitText: 'the leading spans of the cloud crossed back',
  openText: (stopLoss) => `SL ${stopLoss} at the candle before. Exit when the cloud crosses back.`,
  read: (bars, params) => {
    const settings = resolveIchimokuSettings(params);
    const lines = ichimokuLines(bars, settings);
    return {
      entry: (i) => ichimokuEntry(bars, lines, i, settings),
      exit: (i, side) => ichimokuExit(lines, i, side),
      note: () => scanIchimoku(bars, params).note,
      maxTradesPerDay: settings.maxTradesPerDay,
    };
  },
};

/** The open MT5 position of the strategy. It keeps the settings it was opened with. */
export interface IchimokuOpenTrade {
  /** Unique MT5 comment, to find an order whose answer was lost. */
  comment: string;
  /** SENDING: saved before it is sent. UNKNOWN: the broker did not confirm it. Neither is ever sent again. */
  status: 'SENDING' | 'UNKNOWN' | 'OPEN';
  ticket?: number;
  symbol: string;
  timeframe: number;
  side: 'BUY' | 'SELL';
  volume: number;
  entry: number;
  stopLoss: number;
  /** Signal candle, broker server time. */
  barTime: number;
  sentAt: number;
  params: Record<string, number>;
  /** Start of the last candle read for exits. */
  readTo: number;
  /** The lines crossed back: everything left must go. */
  all?: boolean;
  /** Lots that were closed by hand, or by a close whose answer was lost. */
  closed: Array<{ volume: number; price: number }>;
  /** SL trail: the price where half is closed; its tries, and whether that part is over. */
  stepTarget?: number;
  stepTries?: number;
  stepDone?: boolean;
  /** Passes in a row on which the terminal did not show the position. */
  missing?: number;
}

export interface IchimokuState {
  /** Symbol and timeframe of `seenBar`. */
  key?: string;
  /** Newest candle already checked for an entry. */
  seenBar?: number;
  day?: number;
  entriesToday?: number;
  trade?: IchimokuOpenTrade;
}

export interface IchimokuDeps {
  brokerAccounts: Pick<BrokerAccountService, 'placeOrder' | 'closePosition' | 'lookupOrderByComment' | 'modifyOrder'>;
  connections: Pick<
    MetaRpcConnectionService, 'priceHistory' | 'listPositions' | 'accountSummary' | 'symbolSpecification' | 'invalidateTerminalPositionReads'
  >;
  journal: Pick<TradeJournalService, 'recordClose'>;
}

export interface IchimokuContext {
  /** Whose rules are traded; Ichimoku Cloud when missing. */
  engine?: CrossEngine;
  ownerId: string;
  accountId: string;
  account: BrokerAccountDocument;
  symbol: string;
  timeframe: number;
  volume: number;
  slippage: number;
  params: Record<string, number>;
  state: IchimokuState;
  /** false: only an open trade is followed to its end (auto trade stopped, or another strategy chosen). */
  allowEntries: boolean;
  /** Live price of a symbol. */
  tick: (symbol: string) => Promise<{ bid: number; ask: number }>;
  /** Saves the state; called before every order, so a crash can never send one twice. */
  persist: (state: IchimokuState) => Promise<void>;
  log: (kind: 'INFO' | 'OPEN' | 'CLOSE' | 'SIGNAL' | 'ERROR', message: string) => void;
  nowSec?: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
/** After this many refusals the lot is held whole; its SL still moves. */
export const STEP_TRIES = 3;
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const sum = (rows: IchimokuOpenTrade['closed']) => round2(rows.reduce((total, row) => total + row.volume, 0));

/** Stop price of the position was touched after the signal candle. Candles are bid prices; a SELL is stopped at the ask. */
function stopTouched(trade: IchimokuOpenTrade, bars: PriceBar[], tick: { bid: number; ask: number }): boolean {
  const spread = Math.max(0, tick.ask - tick.bid);
  return trade.side === 'BUY'
    ? tick.bid <= trade.stopLoss || bars.some((bar) => bar.time > trade.barTime && bar.low <= trade.stopLoss)
    : tick.ask >= trade.stopLoss || bars.some((bar) => bar.time > trade.barTime && bar.high + spread >= trade.stopLoss);
}

/**
 * One auto-trade pass of a cross strategy (Ichimoku Cloud, or `engine`) on the chosen MT5 account, demo or real: follows the open position (closed when
 * its lines cross back, the SL is at the broker), then looks at the newest closed candle for an entry. The
 * candle that closes a trade can open the opposite one in the same pass.
 */
export async function runIchimokuCycle(deps: IchimokuDeps, ctx: IchimokuContext): Promise<{ state: IchimokuState; note?: string }> {
  const nowSec = ctx.nowSec ?? Math.floor(Date.now() / 1000);
  const state: IchimokuState = { ...ctx.state, ...(ctx.state.trade ? { trade: { ...ctx.state.trade } } : {}) };
  if (state.trade) await follow(deps, ctx, state, nowSec);
  if (!ctx.allowEntries) return { state };
  return { state, note: await enter(deps, ctx, state, nowSec) };
}

async function follow(deps: IchimokuDeps, ctx: IchimokuContext, state: IchimokuState, nowSec: number): Promise<void> {
  const { read, liveBars, exitText } = ctx.engine ?? ICHIMOKU_ENGINE;
  const trade = state.trade!;
  const { platform } = ctx.account;
  const terminalId = ctx.account.terminalId!;
  if (trade.status !== 'OPEN') {
    const found = await deps.brokerAccounts.lookupOrderByComment(ctx.ownerId, ctx.accountId, {
      comment: trade.comment, symbol: trade.symbol, side: trade.side, volume: trade.volume,
    });
    if (found.status === 'found') {
      Object.assign(trade, { status: 'OPEN', ticket: found.ticket });
      if (slTrailOn(trade.params)) trade.stepTarget ??= roundIchimokuPrice(trade.symbol, slTrailRiskStep(trade.entry, trade.stopLoss));
      ctx.log('OPEN', `${trade.side} ${trade.symbol}: the order was found at the broker, ticket ${found.ticket}.`);
    } else {
      if (found.status === 'not_found' && nowSec - trade.sentAt > PD_LIMIT_RECOVERY_WINDOW_SEC) {
        delete state.trade;
        ctx.log('ERROR', `${trade.side} ${trade.symbol}: the broker never confirmed the order and shows no position. It was not sent again.`);
      }
      return;
    }
  }

  deps.connections.invalidateTerminalPositionReads(platform, terminalId);
  const position = (await deps.connections.listPositions(platform, terminalId)).find((row) => row.ticket === trade.ticket && !row.pending);
  const tick = await ctx.tick(trade.symbol);
  const mark = trade.side === 'BUY' ? tick.bid : tick.ask;
  const raw = await deps.connections.priceHistory(platform, terminalId, {
    symbol: trade.symbol, timeframe: trade.timeframe, maxBars: liveBars,
  });

  if (!position) {
    trade.missing = (trade.missing ?? 0) + 1;
    // Asked twice: one empty answer of the terminal must not end the trade.
    if (nowSec - trade.sentAt < SETTLE_SEC || trade.missing < 2) return;
    const atStop = stopTouched(trade, raw, tick);
    await finish(deps, ctx, state, atStop ? trade.stopLoss : mark, atStop ? 'SL' : 'OTHER',
      atStop ? 'stop loss at the broker' : 'closed at the broker');
    return;
  }
  delete trade.missing;

  // Closed by hand, or by a close whose answer was lost.
  const outside = round2(trade.volume - position.volume - sum(trade.closed));
  if (outside > 0) trade.closed = [...trade.closed, { volume: outside, price: mark }];

  const bars = closedIchimokuBars(raw, nowSec);
  const rules = read(bars, trade.params);
  for (let i = 0; i < bars.length && !trade.all; i += 1) {
    if (bars[i].time <= trade.readTo) continue;
    if (rules.exit(i, trade.side)) trade.all = true;
    trade.readTo = bars[i].time;
  }

  if (!trade.all && trade.stepTarget !== undefined && await followStep(deps, ctx, state, position, raw, mark, tick)) return;
  if (!trade.all) return;
  await ctx.persist(state);
  try {
    await deps.brokerAccounts.closePosition(ctx.ownerId, ctx.accountId, { ticket: position.ticket, volume: 0, slippage: ctx.slippage });
  } catch (error) {
    // Not confirmed: the next pass reads the position again and closes only what is still open.
    ctx.log('ERROR', `Ticket ${trade.ticket}: could not close ${position.volume} lots (${exitText}): ${errorText(error)}. Trying again on the next pass.`);
    return;
  }
  await finish(deps, ctx, state, mark, 'OTHER', exitText);
}

/**
 * SL trail (strategies/sl-trail.ts): at 1R half is closed and the SL of the rest moves to the entry. Every part is tried
 * again on the next pass until the broker accepts it. True when the trade ended here.
 */
async function followStep(
  deps: IchimokuDeps, ctx: IchimokuContext, state: IchimokuState, position: { ticket: number; volume: number },
  raw: PriceBar[], mark: number, tick: { bid: number; ask: number },
): Promise<boolean> {
  const trade = state.trade!;
  const buy = trade.side === 'BUY';
  if (!trade.stepDone) {
    const spread = Math.max(0, tick.ask - tick.bid);
    const seen = raw.filter((bar) => bar.time > trade.barTime).map((bar) => (buy ? bar.high : bar.low + spread));
    if (!trade.stepTries && ![mark, ...seen].some((price) => slTrailReached(trade.side, price, trade.stepTarget!))) return false;
    // A part already gone counts as the half.
    const half = sum(trade.closed) > 0 ? 0 : partialCloseVolume(position.volume, 50);
    if (half > 0) {
      trade.stepTries = (trade.stepTries ?? 0) + 1;
      await ctx.persist(state);
      try {
        await deps.brokerAccounts.closePosition(ctx.ownerId, ctx.accountId, { ticket: position.ticket, volume: half, slippage: ctx.slippage });
        trade.closed = [...trade.closed, { volume: half, price: mark }];
        trade.stepDone = true;
      } catch (error) {
        trade.stepDone = trade.stepTries >= STEP_TRIES;
        ctx.log('ERROR', `Ticket ${trade.ticket}: SL trail could not close ${half} of ${position.volume} lots: ${errorText(error)}.`);
      }
    } else trade.stepDone = true;
    if (trade.stepDone) ctx.log('INFO', `Ticket ${trade.ticket}: SL trail, ${trade.stepTarget} reached; ${sum(trade.closed) > 0 ? `${sum(trade.closed)} of ${trade.volume} lots closed` : `${trade.volume} lots kept open`}, SL to entry ${trade.entry}.`);
  }
  const entry = roundIchimokuPrice(trade.symbol, trade.entry);
  if (buy ? trade.stopLoss >= entry : trade.stopLoss <= entry) return false;
  try {
    if (buy ? mark <= entry : mark >= entry) {
      await deps.brokerAccounts.closePosition(ctx.ownerId, ctx.accountId, { ticket: position.ticket, volume: 0, slippage: ctx.slippage });
      await finish(deps, ctx, state, mark, 'OTHER', 'SL trail: the price is back at the entry');
      return true;
    }
    // Too close for the broker (a gold distance, so not for currencies): tried again on the next pass.
    if (stopTooClose(trade.side, mark, entry) && Math.abs(entry) > 20) return false;
    await deps.brokerAccounts.modifyOrder(ctx.ownerId, ctx.accountId, { ticket: position.ticket, stopLoss: entry });
    trade.stopLoss = entry;
  } catch (error) {
    ctx.log('ERROR', `Ticket ${trade.ticket}: SL trail could not move the SL to the entry ${entry}: ${errorText(error)}. Trying again on the next pass.`);
  }
  return false;
}

/** The position is gone: one journal line with the average price of all its parts. */
async function finish(
  deps: IchimokuDeps, ctx: IchimokuContext, state: IchimokuState, price: number, exitReason: 'SL' | 'OTHER', why: string,
): Promise<void> {
  const trade = state.trade!;
  const rest = Math.max(0, trade.volume - sum(trade.closed));
  const average = roundIchimokuPrice(
    trade.symbol, (trade.closed.reduce((total, row) => total + row.volume * row.price, 0) + rest * price) / trade.volume,
  );
  delete state.trade;
  ctx.log('CLOSE', `Ticket ${trade.ticket}: ${trade.side} ${trade.symbol} ended, ${why} at ${price}. Average exit ${average}, entry ${trade.entry}.`);
  await deps.journal.recordClose({
    ownerId: ctx.ownerId, accountId: ctx.accountId, ticket: trade.ticket!, symbol: trade.symbol, side: trade.side, volume: trade.volume,
    entryPrice: trade.entry, exitPrice: average, exitReason, tp1Hit: false, tp2Hit: false, stopLoss: trade.stopLoss, strategyId: (ctx.engine ?? ICHIMOKU_ENGINE).strategyId,
  });
}

async function enter(deps: IchimokuDeps, ctx: IchimokuContext, state: IchimokuState, nowSec: number): Promise<string | undefined> {
  const engine = ctx.engine ?? ICHIMOKU_ENGINE;
  const blocked = engine.blocked?.(ctx.account, ctx.symbol);
  if (blocked) return blocked;
  const { platform } = ctx.account;
  const terminalId = ctx.account.terminalId!;
  const { symbol, timeframe } = ctx;
  const raw = await deps.connections.priceHistory(platform, terminalId, { symbol, timeframe, maxBars: engine.liveBars });
  const bars = closedIchimokuBars(raw, nowSec);
  const last = bars.at(-1);
  if (!last) return `${engine.name} is waiting for candles.`;
  const key = `${symbol.toUpperCase()}|${timeframe}`;
  const seenBefore = state.seenBar;
  const fresh = state.key === key && seenBefore !== undefined;
  if (fresh && last.time <= seenBefore) return undefined;
  Object.assign(state, { key, seenBar: last.time });
  // Just started: a candle that closed before that is not traded.
  if (!fresh) return `${engine.name} is on: the next closed candle is checked first.`;

  const rules = engine.read(bars, ctx.params);
  const setup = rules.entry(bars.length - 1);
  if (!setup) return state.trade ? 'A trade is open.' : rules.note();
  const { side } = setup;
  if (state.trade) {
    // The opposite trade is not closed yet (refused, or this candle came only now): look at this candle again.
    if (state.trade.side !== side) state.seenBar = seenBefore;
    return `${side} setup waits: a trade is still open.`;
  }
  if (setup.skipped) return `${side} skipped: ${setup.skipped}.`;
  const period = inferBarPeriodSeconds(raw) || 60;
  const age = nowSec + brokerServerOffsetSec(raw) - (last.time + period);
  if (age > Math.max(LATE_MIN_SEC, period * LATE_SHARE)) return `${side} skipped: the candle closed ${Math.round(age / 60)} minutes ago.`;
  const day = ichimokuDay(last.time);
  if (state.day !== day) Object.assign(state, { day, entriesToday: 0 });
  if (rules.maxTradesPerDay > 0 && state.entriesToday! >= rules.maxTradesPerDay) {
    return `${side} skipped: ${rules.maxTradesPerDay} trades were already taken today.`;
  }

  const stopLoss = roundIchimokuPrice(symbol, setup.stopLoss);
  const tick = await ctx.tick(symbol);
  if (side === 'BUY' ? tick.bid <= stopLoss : tick.ask >= stopLoss) return `${side} skipped: the price is already at its stop ${stopLoss}.`;
  const [summary, spec, positions] = await Promise.all([
    deps.connections.accountSummary(platform, terminalId).catch(() => undefined),
    deps.connections.symbolSpecification(platform, terminalId, symbol).catch(() => undefined),
    deps.connections.listPositions(platform, terminalId),
  ]);
  // Without hedging MT5 merges positions of one symbol, and then the exit would close somebody else's lots.
  if (summary?.marginMode !== 'HEDGING' && positions.some((row) => row.symbol.toUpperCase() === symbol.toUpperCase())) {
    return `${side} skipped: this account has no hedging and already holds ${symbol}.`;
  }

  const volume = normalizeVolume(ctx.volume, spec);
  const trade: IchimokuOpenTrade = {
    comment: `TAI-${engine.commentTag}-${last.time}-${side[0]}`,
    status: 'SENDING', symbol, timeframe, side, volume,
    entry: side === 'BUY' ? tick.ask : tick.bid, stopLoss, barTime: last.time, sentAt: nowSec, params: ctx.params,
    readTo: last.time, closed: [],
  };
  state.trade = trade;
  state.entriesToday = (state.entriesToday ?? 0) + 1;
  await ctx.persist(state);
  const text = `${side} ${volume} ${symbol}`;
  try {
    const { execution } = await deps.brokerAccounts.placeOrder(ctx.ownerId, ctx.accountId, {
      symbol, side, volume, stopLoss, comment: trade.comment,
    });
    if (execution.price) trade.entry = execution.price;
    if (slTrailOn(trade.params)) trade.stepTarget = roundIchimokuPrice(symbol, slTrailRiskStep(trade.entry, stopLoss));
    Object.assign(trade, execution.order ? { status: 'OPEN', ticket: execution.order } : { status: 'UNKNOWN' });
    ctx.log('OPEN', `${text} @ ${trade.entry}, ${engine.openText(stopLoss)} Ticket ${trade.ticket ?? 'being looked up'}.`);
  } catch (error) {
    if (error instanceof MetaRpcUnknownOutcomeError) {
      trade.status = 'UNKNOWN';
      ctx.log('ERROR', `${text}: the broker did not confirm the order. It is looked up and not sent again.`);
    } else {
      delete state.trade;
      state.entriesToday -= 1;
      ctx.log('ERROR', `${text} was not placed: ${errorText(error)}`);
    }
  }
  return undefined;
}
