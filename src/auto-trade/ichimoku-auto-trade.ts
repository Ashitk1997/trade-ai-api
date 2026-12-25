import type { BrokerAccountDocument } from '../brokers/broker-account.schema';
import type { BrokerAccountService } from '../brokers/broker-account.service';
import type { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcUnknownOutcomeError } from '../brokers/metarpc.types';
import { normalizeVolume, PD_LIMIT_RECOVERY_WINDOW_SEC } from '../liquidity-sweep-fvg/pd-limit-orders';
import { closedIchimokuBars, ICHIMOKU_LIVE_BARS, roundIchimokuPrice } from '../strategies/ichimoku-cloud.live';
import {
  ichimokuDay, ichimokuEntry, ichimokuExits, ichimokuLines, IchimokuPart, resolveIchimokuSettings, scanIchimoku,
} from '../strategies/ichimoku-cloud.strategy';
import { brokerServerOffsetSec } from '../strategies/pd-fvg-fib-vp.strategy';
import { inferBarPeriodSeconds } from '../strategies/strategy-bar-timeframe.util';
import type { PriceBar } from '../strategies/strategy.types';
import type { TradeJournalService } from './trade-journal.service';

/** Parts the position is closed in. */
const PARTS = 3;
/** An entry is late once half of the next candle has passed (never less than a minute). */
const LATE_SHARE = 0.5;
const LATE_MIN_SEC = 60;
/** A position the terminal does not show yet right after the order is not a closed one. */
const SETTLE_SEC = 60;

const PART_TEXT: Record<IchimokuPart, string> = {
  CONVERSION: 'candle closed beyond the conversion line', BASE: 'candle closed beyond the base line', CLOUD: 'candle closed back in the cloud',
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
  volumeStep: number;
  volumeMin: number;
  entry: number;
  stopLoss: number;
  /** Signal candle, broker server time. */
  barTime: number;
  sentAt: number;
  params: Record<string, number>;
  /** Start of the last candle read for exits. */
  readTo: number;
  due: IchimokuPart[];
  /** The cloud was reached: everything left must go. */
  all?: boolean;
  closed: Array<{ part: IchimokuPart | 'OUTSIDE'; volume: number; price: number }>;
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
  brokerAccounts: Pick<BrokerAccountService, 'placeOrder' | 'closePosition' | 'lookupOrderByComment'>;
  connections: Pick<
    MetaRpcConnectionService, 'priceHistory' | 'listPositions' | 'accountSummary' | 'symbolSpecification' | 'invalidateTerminalPositionReads'
  >;
  journal: Pick<TradeJournalService, 'recordClose'>;
}

export interface IchimokuContext {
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
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const sum = (rows: IchimokuOpenTrade['closed']) => round2(rows.reduce((total, row) => total + row.volume, 0));

/** Lots closed in all once `parts` thirds are due; a lot too small to divide leaves with the rest. */
export function volumeAfterParts(trade: Pick<IchimokuOpenTrade, 'volume' | 'volumeStep' | 'volumeMin'>, parts: number): number {
  const units = Math.round(trade.volume / trade.volumeStep);
  const volume = round2(Math.floor((units * parts) / PARTS) * trade.volumeStep);
  // Neither what is closed nor what is left may be below the broker's smallest lot.
  return volume + 1e-9 >= trade.volumeMin && trade.volume - volume + 1e-9 >= trade.volumeMin ? volume : 0;
}

/** Stop price of the position was touched after the signal candle. Candles are bid prices; a SELL is stopped at the ask. */
function stopTouched(trade: IchimokuOpenTrade, bars: PriceBar[], tick: { bid: number; ask: number }): boolean {
  const spread = Math.max(0, tick.ask - tick.bid);
  return trade.side === 'BUY'
    ? tick.bid <= trade.stopLoss || bars.some((bar) => bar.time > trade.barTime && bar.low <= trade.stopLoss)
    : tick.ask >= trade.stopLoss || bars.some((bar) => bar.time > trade.barTime && bar.high + spread >= trade.stopLoss);
}

/**
 * One auto-trade pass of Ichimoku Cloud on the chosen MT5 account, demo or real: follows the open position (thirds are
 * closed on candle closes, the SL is at the broker), then looks at the newest closed candle for an entry.
 */
export async function runIchimokuCycle(deps: IchimokuDeps, ctx: IchimokuContext): Promise<{ state: IchimokuState; note?: string }> {
  const nowSec = ctx.nowSec ?? Math.floor(Date.now() / 1000);
  const state: IchimokuState = { ...ctx.state, ...(ctx.state.trade ? { trade: { ...ctx.state.trade } } : {}) };
  if (state.trade) await follow(deps, ctx, state, nowSec);
  if (!ctx.allowEntries) return { state };
  return { state, note: await enter(deps, ctx, state, nowSec) };
}

async function follow(deps: IchimokuDeps, ctx: IchimokuContext, state: IchimokuState, nowSec: number): Promise<void> {
  const trade = state.trade!;
  const { platform } = ctx.account;
  const terminalId = ctx.account.terminalId!;
  if (trade.status !== 'OPEN') {
    const found = await deps.brokerAccounts.lookupOrderByComment(ctx.ownerId, ctx.accountId, {
      comment: trade.comment, symbol: trade.symbol, side: trade.side, volume: trade.volume,
    });
    if (found.status === 'found') {
      Object.assign(trade, { status: 'OPEN', ticket: found.ticket });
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
    symbol: trade.symbol, timeframe: trade.timeframe, maxBars: ICHIMOKU_LIVE_BARS,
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
  if (outside > 0) trade.closed = [...trade.closed, { part: 'OUTSIDE', volume: outside, price: mark }];

  const bars = closedIchimokuBars(raw, nowSec);
  const lines = ichimokuLines(bars, resolveIchimokuSettings(trade.params));
  for (let i = 0; i < bars.length && !trade.all; i += 1) {
    if (bars[i].time <= trade.readTo) continue;
    for (const part of ichimokuExits(bars, lines, i, trade.side)) {
      if (part === 'CLOUD') trade.all = true;
      else if (!trade.due.includes(part)) trade.due = [...trade.due, part];
    }
    trade.readTo = bars[i].time;
  }

  const wanted = trade.all ? position.volume
    : Math.min(round2(volumeAfterParts(trade, trade.due.length) - sum(trade.closed)), position.volume);
  if (!(wanted > 0)) return;
  const part: IchimokuPart = trade.all ? 'CLOUD' : trade.due[trade.due.length - 1];
  await ctx.persist(state);
  try {
    await deps.brokerAccounts.closePosition(ctx.ownerId, ctx.accountId, {
      ticket: position.ticket, volume: trade.all ? 0 : wanted, slippage: ctx.slippage,
    });
  } catch (error) {
    // Not confirmed: the next pass reads the position again and closes only what is still open.
    ctx.log('ERROR', `Ticket ${trade.ticket}: could not close ${wanted} lots (${PART_TEXT[part]}): ${errorText(error)}. Trying again on the next pass.`);
    return;
  }
  if (trade.all) {
    await finish(deps, ctx, state, mark, 'OTHER', PART_TEXT.CLOUD);
    return;
  }
  trade.closed = [...trade.closed, { part, volume: wanted, price: mark }];
  ctx.log('CLOSE', `Ticket ${trade.ticket}: closed ${wanted} of ${trade.volume} lots at ${mark}, ${PART_TEXT[part]}. The SL stays at ${trade.stopLoss}.`);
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
    entryPrice: trade.entry, exitPrice: average, exitReason, tp1Hit: false, tp2Hit: false, stopLoss: trade.stopLoss, strategyId: 'ICHIMOKU_CLOUD',
  });
}

async function enter(deps: IchimokuDeps, ctx: IchimokuContext, state: IchimokuState, nowSec: number): Promise<string | undefined> {
  const { platform } = ctx.account;
  const terminalId = ctx.account.terminalId!;
  const { symbol, timeframe } = ctx;
  const raw = await deps.connections.priceHistory(platform, terminalId, { symbol, timeframe, maxBars: ICHIMOKU_LIVE_BARS });
  const bars = closedIchimokuBars(raw, nowSec);
  const last = bars.at(-1);
  if (!last) return 'Ichimoku Cloud is waiting for candles.';
  const key = `${symbol.toUpperCase()}|${timeframe}`;
  const fresh = state.key === key && state.seenBar !== undefined;
  if (fresh && last.time <= state.seenBar!) return undefined;
  Object.assign(state, { key, seenBar: last.time });
  // Just started: a candle that closed before that is not traded.
  if (!fresh) return 'Ichimoku Cloud is on: the next closed candle is checked first.';

  const settings = resolveIchimokuSettings(ctx.params);
  const setup = ichimokuEntry(bars, ichimokuLines(bars, settings), bars.length - 1, settings);
  if (!setup) return state.trade ? 'A trade is open.' : scanIchimoku(bars, ctx.params).note;
  const { side } = setup;
  if (state.trade) return `${side} setup not taken: a trade is already open.`;
  if (setup.skipped) return `${side} skipped: ${setup.skipped}.`;
  const period = inferBarPeriodSeconds(raw) || 60;
  const age = nowSec + brokerServerOffsetSec(raw) - (last.time + period);
  if (age > Math.max(LATE_MIN_SEC, period * LATE_SHARE)) return `${side} skipped: the candle closed ${Math.round(age / 60)} minutes ago.`;
  const day = ichimokuDay(last.time);
  if (state.day !== day) Object.assign(state, { day, entriesToday: 0 });
  if (settings.maxTradesPerDay > 0 && state.entriesToday! >= settings.maxTradesPerDay) {
    return `${side} skipped: ${settings.maxTradesPerDay} trades were already taken today.`;
  }

  const stopLoss = roundIchimokuPrice(symbol, setup.stopLoss);
  const tick = await ctx.tick(symbol);
  if (side === 'BUY' ? tick.bid <= stopLoss : tick.ask >= stopLoss) return `${side} skipped: the price is already at its stop ${stopLoss}.`;
  const [summary, spec, positions] = await Promise.all([
    deps.connections.accountSummary(platform, terminalId).catch(() => undefined),
    deps.connections.symbolSpecification(platform, terminalId, symbol).catch(() => undefined),
    deps.connections.listPositions(platform, terminalId),
  ]);
  // Without hedging MT5 merges positions of one symbol, and then the thirds would close somebody else's lots.
  if (summary?.marginMode !== 'HEDGING' && positions.some((row) => row.symbol.toUpperCase() === symbol.toUpperCase())) {
    return `${side} skipped: this account has no hedging and already holds ${symbol}.`;
  }

  const volume = normalizeVolume(ctx.volume, spec);
  const trade: IchimokuOpenTrade = {
    comment: `TAI-ICH-${last.time}-${side[0]}`,
    status: 'SENDING', symbol, timeframe, side, volume,
    volumeStep: spec?.volumeStep && spec.volumeStep > 0 ? spec.volumeStep : 0.01,
    volumeMin: spec?.volumeMin && spec.volumeMin > 0 ? spec.volumeMin : 0.01,
    entry: side === 'BUY' ? tick.ask : tick.bid, stopLoss, barTime: last.time, sentAt: nowSec, params: ctx.params,
    readTo: last.time, due: [], closed: [],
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
    Object.assign(trade, execution.order ? { status: 'OPEN', ticket: execution.order } : { status: 'UNKNOWN' });
    const split = volumeAfterParts(trade, 1) > 0 ? 'Exit in thirds at the conversion line, base line and cloud'
      : volumeAfterParts(trade, 2) > 0 ? 'The lot is too small for three parts: a part at the base line, the rest at the cloud'
        : 'The lot is too small to divide: all of it at the cloud';
    ctx.log('OPEN', `${text} @ ${trade.entry}, SL ${stopLoss} beyond the cloud. ${split}. Ticket ${trade.ticket ?? 'being looked up'}.`);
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
