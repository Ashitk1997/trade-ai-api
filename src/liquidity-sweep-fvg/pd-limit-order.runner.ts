import type { BrokerAccountDocument } from '../brokers/broker-account.schema';
import { partialCloseVolume } from '../auto-trade/profit-protect.util';
import type { BrokerAccountService } from '../brokers/broker-account.service';
import type { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcUnknownOutcomeError } from '../brokers/metarpc.types';
import {
  brokerServerOffsetSec,
  loadPdFvgFibVpBarSet,
  PD_FVG_SIGNAL_TF_SEC,
  runPdSweepFvgEngine,
} from '../strategies/pd-fvg-fib-vp.strategy';
import { slTrailReached } from '../strategies/sl-trail';
import { resolveLsfSettings } from './core';
import {
  limitPriceValid,
  normalizeVolume,
  PD_LIMIT_RECORDS_MAX,
  PD_LIMIT_RECOVERY_WINDOW_SEC,
  PdLimitOrderRecord,
  planPdLimitActions,
  syncLiveRecordsWithBroker,
} from './pd-limit-orders';

export interface PdLimitRunnerDeps {
  brokerAccounts: Pick<BrokerAccountService, 'placeOrder' | 'cancelOrCloseByTicket' | 'lookupOrderByComment' | 'modifyOrder' | 'closePosition'>;
  connections: Pick<
    MetaRpcConnectionService,
    'priceHistory' | 'listPendingOrders' | 'listPositions' | 'accountSummary' | 'symbolSpecification' | 'invalidateTerminalPositionReads'
  >;
}

export interface PdLimitRunContext {
  ownerId: string;
  accountId: string;
  symbol: string;
  volume: number;
  params: Record<string, number>;
  records: PdLimitOrderRecord[];
  account: BrokerAccountDocument;
  tick: { bid: number; ask: number };
  /** False: no new limit, and limits that wait are cancelled; filled trades go on. */
  allowEntries?: boolean;
  /** Persists `records` (called before every broker send, so a crash can never cause a re-send). */
  persist: (records: PdLimitOrderRecord[]) => Promise<void>;
  log: (kind: 'INFO' | 'OPEN' | 'CLOSE' | 'SIGNAL' | 'ERROR', message: string) => void;
  nowSec?: number;
}

export interface PdLimitRunResult {
  records: PdLimitOrderRecord[];
  note: string;
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

/**
 * Break-even (LIVE): once the engine has moved a filled trade's stop to entry (a candle closed +N R in
 * profit), move the broker position's SL to its open price. Retried every cycle until the broker accepts.
 */
async function applyLiveBreakEven(
  deps: PdLimitRunnerDeps,
  ctx: PdLimitRunContext,
  records: PdLimitOrderRecord[],
  engine: ReturnType<typeof runPdSweepFvgEngine>,
  positionRows: Awaited<ReturnType<PdLimitRunnerDeps['connections']['listPositions']>>,
  nowSec: number,
): Promise<void> {
  const bySignal = new Map(engine.signals.map((signal) => [signal.signalId, signal]));
  for (const record of records) {
    if (record.mode !== 'LIVE' || record.status !== 'FILLED' || record.ticket === undefined || record.breakEvenAt !== undefined) continue;
    const signal = bySignal.get(record.signalId);
    const position = positionRows.find((row) => row.ticket === record.ticket && !row.pending);
    // With SL trail the live price decides, below; without it the candles of the engine do.
    if (record.stepTarget === undefined ? signal?.breakEvenAt === undefined : !record.stepTries && !record.stepDone) continue;
    if (!position) continue;
    const price = position.priceOpen > 0 ? position.priceOpen : record.entry;
    const alreadySet = typeof position.stopLoss === 'number'
      && (record.side === 'BUY' ? position.stopLoss >= price : position.stopLoss > 0 && position.stopLoss <= price);
    if (!alreadySet) {
      const passive = record.side === 'BUY' ? ctx.tick.bid > price : ctx.tick.ask < price;
      if (!passive && record.stepTarget !== undefined) {
        try {
          await deps.brokerAccounts.closePosition(ctx.ownerId, ctx.accountId, { ticket: record.ticket, volume: 0 });
          Object.assign(record, { breakEvenAt: nowSec, breakEvenPrice: price, updatedAt: nowSec });
          ctx.log('CLOSE', `${record.side} ${record.ticket}: SL trail, price is back at entry ${price}; closed at market.`);
        } catch (error) {
          ctx.log('ERROR', `${record.side} ${record.ticket}: could not close at entry ${price}: ${errorText(error)} (retrying next cycle).`);
        }
        continue;
      }
      if (!passive) {
        ctx.log('INFO', `${record.side} ${record.ticket}: break-even due but price is back at entry ${price}; waiting.`);
        continue;
      }
      try {
        await deps.brokerAccounts.modifyOrder(ctx.ownerId, ctx.accountId, { ticket: record.ticket, stopLoss: price });
      } catch (error) {
        ctx.log('ERROR', `${record.side} ${record.ticket}: could not move SL to entry ${price}: ${errorText(error)} (retrying next cycle).`);
        continue;
      }
    }
    record.breakEvenAt = nowSec;
    record.breakEvenPrice = price;
    record.updatedAt = nowSec;
    ctx.log('INFO', `${record.side} ${record.ticket}: SL moved to entry ${price} (break-even level reached).`);
  }
}

/** After this many refusals the lot is held whole; its SL still moves. */
const STEP_TRIES = 3;

/**
 * SL trail (LIVE, strategies/sl-trail.ts): once the price reaches the step, half of the position is closed. The SL then
 * moves to the entry in applyLiveBreakEven.
 */
async function applyLiveStep(
  deps: PdLimitRunnerDeps,
  ctx: PdLimitRunContext,
  records: PdLimitOrderRecord[],
  positionRows: Awaited<ReturnType<PdLimitRunnerDeps['connections']['listPositions']>>,
  nowSec: number,
): Promise<void> {
  const open = records.filter((row) => row.mode === 'LIVE' && row.status === 'FILLED' && row.stepTarget !== undefined && !row.stepDone
    && positionRows.some((position) => position.ticket === row.ticket && !position.pending));
  if (!open.length) return;
  const minutes = await deps.connections.priceHistory(ctx.account.platform, ctx.account.terminalId!, { symbol: ctx.symbol, timeframe: 1, maxBars: 5 });
  const spread = Math.max(0, ctx.tick.ask - ctx.tick.bid);
  for (const record of open) {
    const position = positionRows.find((row) => row.ticket === record.ticket)!;
    const mark = record.side === 'BUY' ? ctx.tick.bid : ctx.tick.ask;
    // A limit is filled by a price that comes from the side of the target: only minutes after the fill count.
    const seen = minutes.filter((bar) => record.filledAt !== undefined && bar.time >= record.filledAt)
      .map((bar) => (record.side === 'BUY' ? bar.high : bar.low + spread));
    if (!record.stepTries && ![mark, ...seen].some((price) => slTrailReached(record.side, price, record.stepTarget!))) continue;
    // Smaller than the order: the half was closed by a request whose answer was lost, or the user closed a part.
    const half = position.volume < record.volume - 0.0005 ? 0 : partialCloseVolume(position.volume, 50);
    if (half > 0) {
      record.stepTries = (record.stepTries ?? 0) + 1;
      record.updatedAt = nowSec;
      await ctx.persist(records);
      try {
        await deps.brokerAccounts.closePosition(ctx.ownerId, ctx.accountId, { ticket: position.ticket, volume: half });
        record.stepDone = true;
      } catch (error) {
        record.stepDone = record.stepTries >= STEP_TRIES;
        ctx.log('ERROR', `${record.side} ${record.ticket}: SL trail could not close ${half} of ${position.volume} lots: ${errorText(error)}.`);
        continue;
      }
    } else record.stepDone = true;
    ctx.log('INFO', `${record.side} ${record.ticket}: SL trail, ${record.stepTarget} reached; ${half > 0 ? `closed ${half} of ${position.volume} lots` : `${position.volume} lots kept open`}.`);
  }
}

/**
 * One auto-trade cycle for PDH_PDL_FVG_FIB and PDH_PDL_BREAKOUT_FVG: replay the engine on closed candles, then place, sync and
 * cancel broker LIMIT orders (LIVE) or follow the simulation (PAPER). Broker SL/TP close filled trades.
 */
export async function runPdLimitCycle(deps: PdLimitRunnerDeps, ctx: PdLimitRunContext): Promise<PdLimitRunResult> {
  const realNowSec = ctx.nowSec ?? Math.floor(Date.now() / 1000);
  const { account, symbol } = ctx;
  const terminalId = account.terminalId!;
  const platform = account.platform;
  const records = ctx.records.map((record) => ({ ...record }));
  const settings = resolveLsfSettings(ctx.params);
  const live = account.liveTradingEnabled === true && account.tradingMode === 'LIVE';
  const mode: 'LIVE' | 'PAPER' = live ? 'LIVE' : 'PAPER';

  const bars = await loadPdFvgFibVpBarSet(
    (timeframe, maxBars) => deps.connections.priceHistory(platform, terminalId, { symbol, timeframe, maxBars }),
    realNowSec,
  );
  const engine = runPdSweepFvgEngine(bars.m15, ctx.params, symbol, bars.d1, { nowSec: realNowSec });
  // Candle and signal times are broker server time: compare deadlines and stamp records on the same clock.
  const nowSec = realNowSec + brokerServerOffsetSec(bars.m15);

  let pendingRows: Awaited<ReturnType<typeof deps.connections.listPendingOrders>> = [];
  let positionRows: Awaited<ReturnType<typeof deps.connections.listPositions>> = [];
  if (live) {
    deps.connections.invalidateTerminalPositionReads(platform, terminalId);
    [pendingRows, positionRows] = await Promise.all([
      deps.connections.listPendingOrders(platform, terminalId),
      deps.connections.listPositions(platform, terminalId),
    ]);

    // Orders whose send outcome is unknown: find them by comment, never send them again.
    for (const record of records) {
      if (record.mode !== 'LIVE' || (record.status !== 'CREATED' && record.status !== 'UNKNOWN')) continue;
      const found = await deps.brokerAccounts.lookupOrderByComment(ctx.ownerId, ctx.accountId, {
        comment: record.comment,
        symbol,
        side: record.side,
        volume: record.volume,
      });
      if (found.status === 'found') {
        record.ticket = found.ticket;
        record.status = found.pending ? 'PENDING' : 'FILLED';
        if (!found.pending) record.filledAt = nowSec;
        record.updatedAt = nowSec;
        ctx.log('INFO', `Recovered ${record.side} limit ${found.ticket} by comment ${record.comment}.`);
      } else if (found.status === 'not_found' && nowSec - (record.sentAt ?? record.updatedAt) > PD_LIMIT_RECOVERY_WINDOW_SEC) {
        record.status = 'REJECTED';
        record.reason = 'send outcome unknown and no order found at the broker; not re-sent';
        record.updatedAt = nowSec;
        ctx.log('ERROR', `${record.side} limit ${record.comment}: ${record.reason}.`);
      }
    }
    for (const change of syncLiveRecordsWithBroker(
      records,
      { pendingTickets: new Set(pendingRows.map((row) => row.ticket)), positionTickets: new Set(positionRows.map((row) => row.ticket)) },
      engine,
      nowSec,
    )) {
      ctx.log(change.record.status === 'FILLED' ? 'OPEN' : 'INFO', change.message);
    }
    await applyLiveStep(deps, ctx, records, positionRows, nowSec);
    await applyLiveBreakEven(deps, ctx, records, engine, positionRows, nowSec);
  }

  const actions = planPdLimitActions({
    engine,
    records,
    nowSec,
    mode,
    periodSec: PD_FVG_SIGNAL_TF_SEC,
    expiryCandles: settings.pendingExpiryCandles,
    breakout: settings.setupMode === 'BREAKOUT',
  });

  if (ctx.allowEntries === false) {
    for (const record of records) {
      if (record.status !== 'PENDING') continue;
      try {
        if (record.mode === 'LIVE' && record.ticket !== undefined) {
          await deps.brokerAccounts.cancelOrCloseByTicket(ctx.ownerId, ctx.accountId, record.ticket);
        }
        Object.assign(record, { status: 'CANCELLED', reason: 'strategy switched off', updatedAt: nowSec });
        ctx.log('INFO', `${record.side} limit ${record.ticket ?? record.entry} cancelled: strategy switched off.`);
      } catch (error) {
        ctx.log('ERROR', `Could not cancel ${record.side} limit ${record.ticket}: ${errorText(error)} (retrying next cycle).`);
      }
    }
  }

  for (const action of actions) {
    if (ctx.allowEntries === false && action.kind !== 'UPDATE') continue;
    if (action.kind === 'UPDATE') {
      const record = records.find((row) => row.signalId === action.signalId);
      if (!record) continue;
      Object.assign(record, action.patch, { updatedAt: nowSec });
      if (action.message) ctx.log(action.patch.exit ? 'CLOSE' : 'INFO', action.message);
      continue;
    }

    if (action.kind === 'CANCEL') {
      const record = records.find((row) => row.signalId === action.signalId);
      if (!record?.ticket) continue;
      try {
        await deps.brokerAccounts.cancelOrCloseByTicket(ctx.ownerId, ctx.accountId, record.ticket);
        record.status = action.status;
        record.reason = action.reason;
        record.updatedAt = nowSec;
        ctx.log('INFO', `${record.side} limit ${record.ticket} ${action.status.toLowerCase()}: ${action.reason}.`);
      } catch (error) {
        ctx.log('ERROR', `Could not cancel ${record.side} limit ${record.ticket}: ${errorText(error)} (retrying next cycle).`);
      }
      continue;
    }

    // PLACE
    const { signal } = action;
    const describe = `${signal.side} LIMIT ${signal.entry} SL ${signal.stopLoss} TP ${signal.takeProfit}`;
    if (action.mode === 'PAPER') {
      records.push({
        signalId: signal.signalId,
        side: signal.side,
        dayKey: signal.dayKey,
        entry: signal.entry,
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        volume: ctx.volume,
        mode: 'PAPER',
        status: 'PENDING',
        comment: action.comment,
        createdAt: signal.createdAt,
        expiresAt: action.expiresAt,
        updatedAt: nowSec,
      });
      ctx.log('SIGNAL', `Paper ${describe} (no broker order: account is not in live mode).`);
      continue;
    }

    if (!limitPriceValid(signal.side, signal.entry, ctx.tick)) {
      ctx.log('INFO', `${describe}: price is already at/through the entry (bid ${ctx.tick.bid} / ask ${ctx.tick.ask}); waiting.`);
      continue;
    }
    const sameSymbol = (row: { symbol: string }) => row.symbol.toUpperCase() === symbol.toUpperCase();
    let summary: Awaited<ReturnType<typeof deps.connections.accountSummary>> | undefined;
    try {
      summary = await deps.connections.accountSummary(platform, terminalId);
    } catch {
      summary = undefined;
    }
    if (summary?.marginMode !== 'HEDGING') {
      const opposite = [...positionRows, ...pendingRows].some((row) => sameSymbol(row) && row.side !== signal.side);
      if (opposite) {
        ctx.log('INFO', `${describe}: skipped on a ${summary?.marginMode ?? 'non-hedging'} account because an opposite ${symbol} position/order exists.`);
        continue;
      }
    }
    if (summary && typeof summary.freeMargin === 'number' && summary.freeMargin <= 0) {
      ctx.log('INFO', `${describe}: skipped, no free margin.`);
      continue;
    }
    let spec: Awaited<ReturnType<typeof deps.connections.symbolSpecification>> | undefined;
    try {
      spec = await deps.connections.symbolSpecification(platform, terminalId, symbol);
    } catch {
      spec = undefined;
    }
    const volume = normalizeVolume(ctx.volume, spec);

    const record: PdLimitOrderRecord = {
      signalId: signal.signalId,
      side: signal.side,
      dayKey: signal.dayKey,
      entry: signal.entry,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      volume,
      ...(signal.stepTarget === undefined ? {} : { stepTarget: signal.stepTarget }),
      mode: 'LIVE',
      status: 'CREATED',
      comment: action.comment,
      createdAt: signal.createdAt,
      expiresAt: action.expiresAt,
      sentAt: nowSec,
      updatedAt: nowSec,
    };
    records.push(record);
    await ctx.persist(records);
    try {
      const placed = await deps.brokerAccounts.placeOrder(ctx.ownerId, ctx.accountId, {
        symbol,
        orderType: signal.side === 'BUY' ? 'BUY_LIMIT' : 'SELL_LIMIT',
        volume,
        price: signal.entry,
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        comment: action.comment,
      });
      record.ticket = placed.execution.order ?? undefined;
      record.status = record.ticket ? 'PENDING' : 'UNKNOWN';
      record.updatedAt = nowSec;
      ctx.log('OPEN', `${describe} · ${volume} lot · ticket ${record.ticket ?? 'pending lookup'}.`);
    } catch (error) {
      record.updatedAt = nowSec;
      if (error instanceof MetaRpcUnknownOutcomeError) {
        record.status = 'UNKNOWN';
        record.reason = 'send outcome unknown; looking it up by comment';
        ctx.log('ERROR', `${describe}: ${record.reason}.`);
      } else {
        record.status = 'REJECTED';
        record.reason = errorText(error);
        ctx.log('ERROR', `${describe} rejected: ${record.reason}`);
      }
    }
  }

  const levels = engine.levels.at(-1);
  const active = records.filter((row) => row.status === 'PENDING' || row.status === 'CREATED' || row.status === 'UNKNOWN');
  const note = levels
    ? `PDH ${levels.pdh} / PDL ${levels.pdl} · ${mode} · active limits: ${active.length ? active.map((row) => `${row.side} @ ${row.entry}`).join(', ') : 'none'}`
    : 'Waiting for a completed previous trading day.';
  return { records: records.slice(-PD_LIMIT_RECORDS_MAX), note };
}
