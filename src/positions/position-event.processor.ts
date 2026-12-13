import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { MrpcStreamName, MonitoredAccountContext, InternalPositionEventType } from './position.types';
import {
  connectStateIndicatesReady,
  readArray,
  readConnectState,
  readFloatingProfit,
  readNumber,
  readRecord,
  readSide,
  readString,
  readTicketIdArray,
  readUnixTime,
} from './mrpc-stream-parse.util';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcLiveTicksService } from '../brokers/metarpc-live-ticks.service';
import { PositionRepository } from './position.repository';
import { PositionGateway } from './position.gateway';
import { isPendingMt5Type } from '../brokers/mt5-order-kind.util';

@Injectable()
export class PositionEventProcessor {
  private readonly logger = new Logger(PositionEventProcessor.name);
  private readonly profitFlushTimers = new Map<string, NodeJS.Timeout>();
  private readonly profitPending = new Map<string, { profit: number; lastUpdatedAt: number; priceCurrent?: number }>();
  private readonly ticketSnapshots = new Map<string, string>();
  private readonly markPollAt = new Map<string, number>();
  private readonly profitListRefreshAt = new Map<string, number>();

  constructor(
    private readonly repository: PositionRepository,
    @Inject(forwardRef(() => PositionGateway))
    private readonly gateway: PositionGateway,
    private readonly liveTicks: MetaRpcLiveTicksService,
    private readonly connections: MetaRpcConnectionService,
  ) {}

  private reconcile?: (context: MonitoredAccountContext, reason: string) => Promise<unknown>;

  bindReconcile(handler: (context: MonitoredAccountContext, reason: string) => Promise<unknown>) {
    this.reconcile = handler;
  }

  async handleStream(stream: MrpcStreamName, data: Record<string, unknown>, context: MonitoredAccountContext) {
    switch (stream) {
      case 'OnTrade':
        await this.handleOnTrade(data, context);
        break;
      case 'OnPositionProfit':
        await this.handleOnPositionProfit(data, context);
        break;
      case 'OnPositionsAndPendingOrdersTickets':
        await this.handleTicketSnapshot(data, context);
        break;
      case 'OnConnectState':
        await this.handleConnectState(data, context);
        break;
      case 'OnTradeTransaction':
        await this.handleOnTradeTransaction(data, context);
        break;
      default:
        break;
    }
  }

  private async handleOnTrade(data: Record<string, unknown>, context: MonitoredAccountContext) {
    const event = readRecord(data, 'eventData', 'event_data') ?? data;
    const accountLogin = context.accountLogin;

    for (const row of readArray(event, 'newPositions', 'new_positions')) {
      await this.applyPositionRow(context, row, 'POSITION_OPENED', accountLogin);
    }
    for (const row of readArray(event, 'updatedPositions', 'updated_positions')) {
      const previousVolume = readNumber(row, 'volumePrevious', 'volume_previous', 'previousVolume');
      const volume = readNumber(row, 'volume', 'Volume') ?? 0;
      const partial = previousVolume !== undefined && volume > 0 && volume < previousVolume;
      await this.applyPositionRow(context, row, partial ? 'POSITION_PARTIALLY_CLOSED' : 'POSITION_MODIFIED', accountLogin);
    }
    for (const row of readArray(event, 'disappearedPositions', 'disappeared_positions')) {
      const ticket = readNumber(row, 'ticket', 'Ticket');
      if (!ticket) continue;
      await this.persistEvent(context, ticket, 'POSITION_CLOSED', 'OnTrade', row);
      const closed = await this.repository.markPositionClosed(context.ownerId, context.accountId, ticket, {
        lastUpdatedAt: Math.floor(Date.now() / 1000),
        profit: readFloatingProfit(row),
        priceCurrent: readNumber(row, 'priceCurrent', 'PriceCurrent'),
        volume: readNumber(row, 'volume', 'Volume'),
      });
      if (closed) {
        this.gateway.emitToOwner(context.ownerId, 'positions:closed', {
          accountId: context.accountId,
          ticket,
          profit: closed.profit,
        });
      }
    }

    for (const row of readArray(event, 'newOrders', 'new_orders')) {
      // A market order also shows up here for a moment; only real pending types are stored.
      if (orderRowIsMarket(row)) continue;
      await this.applyPendingRow(context, row, 'PENDING_ORDER_CREATED');
    }
    for (const row of readArray(event, 'updatedPositions', 'updated_positions')) {
      /* market positions only above */
    }
    for (const row of readArray(event, 'stateChangedOrders', 'state_changed_orders')) {
      const done = pendingOrderFinalState(row);
      // Filled, cancelled, rejected or expired: the order is no longer pending on MT5, so drop it.
      if (done) await this.applyPendingCancel(context, row, done === 'FILLED' ? 'PENDING_ORDER_FILLED' : 'PENDING_ORDER_CANCELLED');
      else if (!orderRowIsMarket(row)) await this.applyPendingRow(context, row, 'PENDING_ORDER_MODIFIED');
    }
    for (const row of readArray(event, 'disappearedOrders', 'disappeared_orders')) {
      await this.applyPendingCancel(context, row);
    }
  }

  private async handleOnPositionProfit(data: Record<string, unknown>, context: MonitoredAccountContext) {
    const root = readRecord(data, 'onPositionProfit', 'onPositionProfitData', 'positionProfit') ?? data;
    let emitted = 0;
    for (const row of readArray(root, 'newPositions', 'new_positions')) {
      if (this.rowHasOpenPositionShape(row)) {
        await this.applyPositionRow(context, row, 'POSITION_OPENED', context.accountLogin);
      }
      if (await this.emitProfitTickFromRow(context, row)) emitted += 1;
    }
    for (const row of readArray(root, 'updatedPositions', 'updated_positions')) {
      if (await this.emitProfitTickFromRow(context, row)) emitted += 1;
    }
    for (const row of readArray(root, 'deletedPositions', 'deleted_positions')) {
      const ticket = readNumber(row, 'ticket', 'Ticket');
      if (!ticket) continue;
      await this.persistEvent(context, ticket, 'POSITION_CLOSED', 'OnPositionProfit', row);
      await this.repository.markPositionClosed(context.ownerId, context.accountId, ticket);
      this.gateway.emitToOwner(context.ownerId, 'positions:closed', { accountId: context.accountId, ticket });
    }
    if (emitted === 0) {
      await this.syncProfitsFromOpenedOrders(context);
    }
  }

  /** MT5 OpenedOrders — authoritative floating P/L when profit stream omits fields. */
  private async syncProfitsFromOpenedOrders(context: MonitoredAccountContext) {
    const now = Date.now();
    const last = this.profitListRefreshAt.get(context.accountId) ?? 0;
    if (now - last < 4_000) return;
    this.profitListRefreshAt.set(context.accountId, now);
    let positions;
    try {
      positions = await this.connections.listPositions('MT5', context.terminalId);
    } catch {
      return;
    }
    for (const p of positions) {
      if (p.profit === undefined) continue;
      await this.emitProfitTickFromRow(context, {
        ticket: p.ticket,
        symbol: p.symbol,
        volume: p.volume,
        priceOpen: p.priceOpen,
        priceCurrent: p.priceCurrent,
        profit: p.profit,
        type: p.side === 'SELL' ? 1 : 0,
      });
    }
  }

  private scheduleProfitFlush(context: MonitoredAccountContext) {
    const key = context.accountId;
    if (this.profitFlushTimers.has(key)) return;
    const timer = setTimeout(() => {
      this.profitFlushTimers.delete(key);
      void this.flushProfitBatch(context);
    }, 500);
    timer.unref();
    this.profitFlushTimers.set(key, timer);
  }

  private async flushProfitBatch(context: MonitoredAccountContext) {
    const prefix = `${context.accountId}:`;
    const entries = [...this.profitPending.entries()].filter(([key]) => key.startsWith(prefix));
    for (const [key, patch] of entries) {
      const ticket = Number(key.split(':')[1]);
      if (!Number.isFinite(ticket)) continue;
      const saved = await this.repository.updateProfitOnly(
        context.accountId,
        ticket,
        patch.profit,
        patch.lastUpdatedAt,
        patch.priceCurrent,
      );
      if (saved) {
        /* Profit lives on open_positions — skip audit rows every flush to limit DB growth. */
      }
      this.profitPending.delete(key);
    }
  }

  private async handleTicketSnapshot(data: Record<string, unknown>, context: MonitoredAccountContext) {
    const root = readRecord(data, 'positionsAndPendingOrdersTickets', 'positionsAndPendingOrdersTicketsData') ?? data;
    const positionTickets = readTicketIdArray(root, 'positionTickets', 'position_tickets');
    const pendingTickets = readTicketIdArray(root, 'pendingOrderTickets', 'pending_order_tickets');
    if (!positionTickets.length && !pendingTickets.length) return;
    const fingerprint = JSON.stringify({
      positions: [...positionTickets].sort((a, b) => a - b),
      pending: [...pendingTickets].sort((a, b) => a - b),
    });
    const previous = this.ticketSnapshots.get(context.accountId);
    this.ticketSnapshots.set(context.accountId, fingerprint);
    if (!previous || previous === fingerprint) return;
    this.logger.debug(
      `Ticket drift account=${context.accountId} positions=${positionTickets.length} pending=${pendingTickets.length}; syncing.`,
    );
    await this.reconcile?.(context, 'OnPositionsAndPendingOrdersTickets');
  }

  private async handleConnectState(data: Record<string, unknown>, context: MonitoredAccountContext) {
    const state = readConnectState(data);
    if (connectStateIndicatesReady(state)) {
      await this.reconcile?.(context, 'OnConnectState');
    }
  }

  private async handleOnTradeTransaction(data: Record<string, unknown>, context: MonitoredAccountContext) {
    const tx = readRecord(data, 'tradeTransaction', 'trade_transaction', 'mqlTradeTransaction') ?? data;
    const dealEntry = readNumber(tx, 'dealEntry', 'deal_entry', 'DealEntry');
    const ticket = readNumber(tx, 'position', 'positionId', 'positionTicket', 'Position', 'PositionTicket');
    if (!ticket) return;
    if (dealEntry === 1) {
      await this.persistEvent(context, ticket, 'POSITION_CLOSED', 'OnTradeTransaction', tx);
    } else if (dealEntry === 0) {
      await this.persistEvent(context, ticket, 'POSITION_OPENED', 'OnTradeTransaction', tx);
    }
  }

  private async applyPositionRow(
    context: MonitoredAccountContext,
    row: Record<string, unknown>,
    eventType: InternalPositionEventType,
    accountLogin: string,
  ) {
    const ticket = readNumber(row, 'ticket', 'Ticket');
    const symbol = readString(row, 'symbol', 'Symbol', 'positionSymbol', 'PositionSymbol');
    const volume = readNumber(row, 'volume', 'Volume');
    const priceOpen = readNumber(row, 'priceOpen', 'PriceOpen', 'price', 'Price');
    if (!ticket || !symbol || volume === undefined || priceOpen === undefined) return;

    const saved = await this.repository.upsertOpenPosition(context.ownerId, context.accountId, context.terminalId, accountLogin, {
      ticket,
      symbol,
      side: readSide(row),
      volume,
      priceOpen,
      priceCurrent: readPositionMark(row),
      stopLoss: readNumber(row, 'sl', 'Sl', 'stopLoss', 'StopLoss'),
      takeProfit: readNumber(row, 'tp', 'Tp', 'takeProfit', 'TakeProfit'),
      profit: readFloatingProfit(row),
      swap: readNumber(row, 'swap', 'Swap'),
      commission: readNumber(row, 'commission', 'Commission'),
      openTime: readUnixTime(row, 'positionTime', 'PositionTime', 'time', 'Time'),
      comment: readString(row, 'comment', 'Comment'),
      magicNumber: readNumber(row, 'magic', 'Magic'),
      positionId: readNumber(row, 'positionId', 'PositionId'),
      lastUpdatedAt: Math.floor(Date.now() / 1000),
      accountId: context.accountId,
      status: 'OPEN',
    });
    await this.persistEvent(context, ticket, eventType, 'OnTrade', row);
    if (!saved) return;
    const payload = this.repository.toSnapshotRow(context.accountId, saved, context);
    const wsEvent = eventType === 'POSITION_OPENED' ? 'positions:opened' : 'positions:updated';
    this.gateway.emitToOwner(context.ownerId, wsEvent, payload);
  }

  private async applyPendingRow(
    context: MonitoredAccountContext,
    row: Record<string, unknown>,
    eventType: InternalPositionEventType,
  ) {
    const ticket = readNumber(row, 'ticket', 'Ticket');
    const symbol = readString(row, 'symbol', 'Symbol');
    const volume = readNumber(row, 'volume', 'Volume');
    const priceOpen = readNumber(row, 'priceOpen', 'PriceOpen', 'price', 'Price');
    if (!ticket || !symbol || volume === undefined || priceOpen === undefined) return;
    await this.repository.upsertPendingOrder(context.ownerId, context.accountId, context.terminalId, {
      ticket,
      symbol,
      side: readSide(row),
      volume,
      priceOpen,
      stopLoss: readNumber(row, 'sl', 'Sl', 'stopLoss', 'StopLoss'),
      takeProfit: readNumber(row, 'tp', 'Tp', 'takeProfit', 'TakeProfit'),
      comment: readString(row, 'comment', 'Comment'),
      orderType: readString(row, 'type', 'Type'),
      pending: true,
    });
    await this.persistEvent(context, ticket, eventType, 'OnTrade', row);
    this.gateway.emitToOwner(context.ownerId, 'pending-orders:updated', {
      accountId: context.accountId,
      ticket,
      symbol,
      eventType,
    });
    await this.emitPendingSnapshot(context);
  }

  private async applyPendingCancel(
    context: MonitoredAccountContext,
    row: Record<string, unknown>,
    eventType: 'PENDING_ORDER_CANCELLED' | 'PENDING_ORDER_FILLED' = 'PENDING_ORDER_CANCELLED',
  ) {
    const ticket = readNumber(row, 'ticket', 'Ticket');
    if (!ticket) return;
    await this.repository.removePendingOrder(context.accountId, ticket);
    await this.persistEvent(context, ticket, eventType, 'OnTrade', row);
    this.gateway.emitToOwner(context.ownerId, 'pending-orders:updated', {
      accountId: context.accountId,
      ticket,
      eventType,
    });
    await this.emitPendingSnapshot(context);
  }

  private rowHasOpenPositionShape(row: Record<string, unknown>) {
    const ticket = readNumber(row, 'ticket', 'Ticket');
    const symbol = readString(row, 'symbol', 'Symbol', 'positionSymbol', 'PositionSymbol');
    const volume = readNumber(row, 'volume', 'Volume');
    const priceOpen = readNumber(row, 'priceOpen', 'PriceOpen', 'price', 'Price');
    return Boolean(ticket && symbol && volume !== undefined && priceOpen !== undefined);
  }

  private async emitProfitTickFromRow(
    context: MonitoredAccountContext,
    row: Record<string, unknown>,
  ): Promise<boolean> {
    const ticket = readNumber(row, 'ticket', 'Ticket');
    if (!ticket) return false;
    let profit = readFloatingProfit(row);
    if (profit === undefined) {
      const open = await this.repository.findOpenPosition(context.accountId, ticket);
      profit = open?.profit;
    }
    if (profit === undefined) return false;
    const key = `${context.accountId}:${ticket}`;
    const priceCurrent = await this.resolveMarkForProfitRow(context, row, ticket);
    this.profitPending.set(key, {
      profit,
      lastUpdatedAt: Math.floor(Date.now() / 1000),
      priceCurrent,
    });
    this.gateway.emitToOwner(context.ownerId, 'positions:profit', {
      accountId: context.accountId,
      ticket,
      profit,
      source: 'mrpc',
      ...(priceCurrent !== undefined ? { priceCurrent } : {}),
    });
    this.scheduleProfitFlush(context);
    return true;
  }

  private async resolveMarkForProfitRow(
    context: MonitoredAccountContext,
    row: Record<string, unknown>,
    ticket: number,
  ): Promise<number | undefined> {
    const fromRow = readPositionMark(row);
    if (fromRow !== undefined && fromRow > 0) return fromRow;

    const bid = readNumber(row, 'bid', 'Bid', 'lastBid', 'LastBid');
    const ask = readNumber(row, 'ask', 'Ask', 'lastAsk', 'LastAsk');
    let side = readSide(row);
    if (bid !== undefined && ask !== undefined && bid > 0 && ask > 0) {
      if (side === 'SELL') return ask;
      if (side === 'BUY') return bid;
      return (bid + ask) / 2;
    }

    const open = await this.repository.findOpenPosition(context.accountId, ticket);
    if (!open?.symbol) return undefined;
    side = open.side;
    const symbol = String(open.symbol).trim();
    this.liveTicks.warmTickStream(context.terminalId, symbol);
    const cached = this.liveTicks.latest(context.terminalId, symbol);
    if (cached?.bid && cached?.ask && cached.bid > 0 && cached.ask > 0) {
      return side === 'SELL' ? cached.ask : cached.bid;
    }

    const pollKey = `${context.terminalId}:${symbol}`;
    const now = Date.now();
    const lastPoll = this.markPollAt.get(pollKey) ?? 0;
    if (now - lastPoll < 2_000) return open.priceCurrent;
    this.markPollAt.set(pollKey, now);
    try {
      const polled = await this.connections.symbolInfoTick('MT5', context.terminalId, symbol);
      if (polled.bid > 0 && polled.ask > 0) {
        return side === 'SELL' ? polled.ask : polled.bid;
      }
    } catch {
      /* stream/poll unavailable */
    }
    return open.priceCurrent;
  }

  private async emitPendingSnapshot(context: MonitoredAccountContext) {
    const pendingRows = await this.repository.listPendingOrders(context.ownerId, context.accountId);
    this.gateway.emitToOwner(context.ownerId, 'pending-orders:snapshot', {
      accountId: context.accountId,
      orders: pendingRows.map((row) => this.repository.toPendingRow(context.accountId, row as never)),
    });
  }

  private async persistEvent(
    context: MonitoredAccountContext,
    ticket: number | undefined,
    eventType: InternalPositionEventType,
    sourceStream: string,
    payload: Record<string, unknown>,
  ) {
    const dedupeKey = createHash('sha256')
      .update(`${context.accountId}:${eventType}:${sourceStream}:${ticket ?? 'na'}:${JSON.stringify(payload)}`)
      .digest('hex');
    await this.repository.recordEvent({
      ownerId: context.ownerId,
      accountId: context.accountId,
      terminalId: context.terminalId,
      ticket,
      eventType,
      dedupeKey,
      sourceStream,
      payload,
    });
  }
}

function readPositionMark(row: Record<string, unknown>): number | undefined {
  return readNumber(
    row,
    'priceCurrent',
    'PriceCurrent',
    'currentPrice',
    'CurrentPrice',
    'positionPrice',
    'PositionPrice',
    'price',
    'Price',
  );
}

/** Order row whose type is a market BUY/SELL (not a pending limit/stop). Unknown type is not treated as market. */
export function orderRowIsMarket(row: Record<string, unknown>): boolean {
  const type = row.type ?? row.Type ?? row.orderType ?? row.OrderType;
  if (type === undefined || type === null || type === '') return false;
  return !isPendingMt5Type(type);
}

/** MT5 order state that ends a pending order (ORDER_STATE_CANCELED 2, FILLED 4, REJECTED 5, EXPIRED 6). */
export function pendingOrderFinalState(row: Record<string, unknown>): 'FILLED' | 'CANCELED' | null {
  const state = (readString(row, 'state', 'State', 'orderState', 'OrderState') ?? '').toUpperCase();
  const num = readNumber(row, 'state', 'State', 'orderState', 'OrderState');
  if (state.endsWith('_FILLED') || num === 4) return 'FILLED';
  if (/_(CANCELED|CANCELLED|REJECTED|EXPIRED)$/.test(state) || num === 2 || num === 5 || num === 6) return 'CANCELED';
  return null;
}
