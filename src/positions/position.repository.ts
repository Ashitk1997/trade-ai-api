import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { MetaRpcPositionInfo } from '../brokers/metarpc.types';
import { PendingOrderSnapshotRow, PositionSnapshotRow, PositionSide } from './position.types';
import { AccountSyncLog } from './schemas/account-sync-log.schema';
import { StoredPendingOrder } from './schemas/pending-order.schema';
import { StoredPosition } from './schemas/position.schema';
import { StoredPositionEvent } from './schemas/position-event.schema';

function definedPatch<T extends Record<string, unknown>>(patch: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) out[key as keyof T] = value as T[keyof T];
  }
  return out;
}

@Injectable()
export class PositionRepository {
  constructor(
    @InjectModel(StoredPosition.name) private readonly positions: Model<StoredPosition>,
    @InjectModel(StoredPendingOrder.name) private readonly pendingOrders: Model<StoredPendingOrder>,
    @InjectModel(StoredPositionEvent.name) private readonly events: Model<StoredPositionEvent>,
    @InjectModel(AccountSyncLog.name) private readonly syncLogs: Model<AccountSyncLog>,
  ) {}

  async upsertOpenPosition(
    ownerId: string,
    accountId: string,
    terminalId: string,
    accountLogin: string,
    patch: Partial<PositionSnapshotRow> & { ticket: number; symbol: string; side: PositionSide; volume: number; priceOpen: number },
  ) {
    const now = patch.lastUpdatedAt ?? Math.floor(Date.now() / 1000);
    const update = definedPatch({
      symbol: patch.symbol,
      side: patch.side,
      volume: patch.volume,
      priceOpen: patch.priceOpen,
      priceCurrent: patch.priceCurrent,
      stopLoss: patch.stopLoss,
      takeProfit: patch.takeProfit,
      profit: patch.profit,
      swap: patch.swap,
      commission: patch.commission,
      openTime: patch.openTime,
      comment: patch.comment,
      positionId: patch.positionId,
      magicNumber: patch.magicNumber as number | undefined,
      lastUpdatedAt: now,
      status: 'OPEN' as const,
      terminalId,
      accountLogin,
    });
    return this.positions.findOneAndUpdate(
      { accountId: new Types.ObjectId(accountId), ticket: patch.ticket },
      {
        $set: { ownerId: new Types.ObjectId(ownerId), accountId: new Types.ObjectId(accountId), ...update },
        $setOnInsert: { ticket: patch.ticket },
      },
      { upsert: true, returnDocument: 'after' },
    ).exec();
  }

  async markPositionClosed(ownerId: string, accountId: string, ticket: number, patch?: Partial<PositionSnapshotRow>) {
    const now = patch?.lastUpdatedAt ?? Math.floor(Date.now() / 1000);
    return this.positions.findOneAndUpdate(
      { accountId: new Types.ObjectId(accountId), ticket },
      {
        $set: definedPatch({
          status: 'CLOSED' as const,
          lastUpdatedAt: now,
          profit: patch?.profit,
          priceCurrent: patch?.priceCurrent,
          volume: patch?.volume,
        }),
      },
      { returnDocument: 'after' },
    ).exec();
  }

  async updateProfitOnly(accountId: string, ticket: number, profit: number, lastUpdatedAt: number, priceCurrent?: number) {
    return this.positions.findOneAndUpdate(
      { accountId: new Types.ObjectId(accountId), ticket, status: 'OPEN' },
      { $set: definedPatch({ profit, lastUpdatedAt, priceCurrent }) },
      { returnDocument: 'after' },
    ).exec();
  }

  async findOpenPosition(accountId: string, ticket: number) {
    return this.positions
      .findOne({
        accountId: new Types.ObjectId(accountId),
        ticket,
        status: 'OPEN',
      })
      .lean()
      .exec();
  }

  async listOpenPositions(ownerId: string, accountId?: string) {
    const query: Record<string, unknown> = {
      ownerId: new Types.ObjectId(ownerId),
      status: 'OPEN',
    };
    if (accountId) query.accountId = new Types.ObjectId(accountId);
    return this.positions.find(query).sort({ accountId: 1, ticket: 1 }).lean().exec();
  }

  async reconcilePositionsFromRest(
    ownerId: string,
    accountId: string,
    terminalId: string,
    accountLogin: string,
    rows: MetaRpcPositionInfo[],
  ) {
    const now = Math.floor(Date.now() / 1000);
    const openTickets = new Set<number>();
    for (const row of rows) {
      openTickets.add(row.ticket);
      await this.upsertOpenPosition(ownerId, accountId, terminalId, accountLogin, {
        ticket: row.ticket,
        symbol: row.symbol,
        side: row.side,
        volume: row.volume,
        priceOpen: row.priceOpen,
        priceCurrent: row.priceCurrent,
        stopLoss: row.stopLoss,
        takeProfit: row.takeProfit,
        profit: row.profit,
        comment: row.comment,
        magicNumber: row.magicNumber,
        lastUpdatedAt: now,
        status: 'OPEN',
        accountId,
      });
    }
    const accountObjectId = new Types.ObjectId(accountId);
    await this.positions.updateMany(
      { accountId: accountObjectId, status: 'OPEN', ticket: { $nin: [...openTickets] } },
      { $set: { status: 'CLOSED', lastUpdatedAt: now } },
    ).exec();
    return { openCount: openTickets.size };
  }

  async upsertPendingOrder(
    ownerId: string,
    accountId: string,
    terminalId: string,
    row: MetaRpcPositionInfo,
  ) {
    const now = Math.floor(Date.now() / 1000);
    await this.pendingOrders.findOneAndUpdate(
      { accountId: new Types.ObjectId(accountId), ticket: row.ticket },
      {
        $set: {
          ownerId: new Types.ObjectId(ownerId),
          accountId: new Types.ObjectId(accountId),
          terminalId,
          symbol: row.symbol,
          side: row.side,
          volume: row.volume,
          priceOpen: row.priceOpen,
          stopLoss: row.stopLoss,
          takeProfit: row.takeProfit,
          orderType: row.orderType,
          comment: row.comment,
          lastUpdatedAt: now,
        },
        $setOnInsert: { ticket: row.ticket },
      },
      { upsert: true },
    ).exec();
  }

  async removePendingOrder(accountId: string, ticket: number) {
    await this.pendingOrders.deleteOne({
      accountId: new Types.ObjectId(accountId),
      ticket,
    }).exec();
  }

  async reconcilePendingFromRest(
    ownerId: string,
    accountId: string,
    terminalId: string,
    rows: MetaRpcPositionInfo[],
  ) {
    const tickets = new Set<number>();
    for (const row of rows) {
      tickets.add(row.ticket);
      await this.upsertPendingOrder(ownerId, accountId, terminalId, row);
    }
    await this.pendingOrders.deleteMany({
      accountId: new Types.ObjectId(accountId),
      ticket: { $nin: [...tickets] },
    }).exec();
    return { pendingCount: tickets.size };
  }

  async listPendingOrders(ownerId: string, accountId?: string) {
    const query: Record<string, unknown> = { ownerId: new Types.ObjectId(ownerId) };
    if (accountId) query.accountId = new Types.ObjectId(accountId);
    return this.pendingOrders.find(query).sort({ accountId: 1, ticket: 1 }).lean().exec();
  }

  async recordEvent(input: {
    ownerId: string;
    accountId: string;
    terminalId: string;
    ticket?: number;
    eventType: StoredPositionEvent['eventType'];
    dedupeKey: string;
    sourceStream: string;
    payload?: Record<string, unknown>;
  }): Promise<boolean> {
    try {
      await this.events.create({
        ownerId: new Types.ObjectId(input.ownerId),
        accountId: new Types.ObjectId(input.accountId),
        terminalId: input.terminalId,
        ticket: input.ticket,
        eventType: input.eventType,
        dedupeKey: input.dedupeKey,
        sourceStream: input.sourceStream,
        payload: input.payload,
      });
      return true;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && (error as { code?: number }).code === 11000) {
        return false;
      }
      throw error;
    }
  }

  async startSyncLog(ownerId: string, accountId: string, terminalId: string, reason: string) {
    return this.syncLogs.create({
      ownerId: new Types.ObjectId(ownerId),
      accountId: new Types.ObjectId(accountId),
      terminalId,
      startedAt: new Date(),
      status: 'STARTED',
      reason,
    });
  }

  async completeSyncLog(
    id: Types.ObjectId,
    status: 'SUCCESS' | 'FAILED',
    patch: { openPositions?: number; pendingOrders?: number; errorMessage?: string },
  ) {
    return this.syncLogs.findByIdAndUpdate(id, {
      $set: {
        status,
        completedAt: new Date(),
        openPositions: patch.openPositions,
        pendingOrders: patch.pendingOrders,
        errorMessage: patch.errorMessage,
      },
    }).exec();
  }

  toSnapshotRow(
    accountId: string,
    doc: StoredPosition,
    account?: { displayName?: string; brokerName?: string; accountLogin?: string },
  ): PositionSnapshotRow {
    return {
      accountId,
      ticket: doc.ticket,
      positionId: doc.positionId,
      symbol: doc.symbol,
      side: doc.side,
      volume: doc.volume,
      priceOpen: doc.priceOpen,
      priceCurrent: doc.priceCurrent,
      stopLoss: doc.stopLoss,
      takeProfit: doc.takeProfit,
      profit: doc.profit,
      swap: doc.swap,
      commission: doc.commission,
      openTime: doc.openTime,
      lastUpdatedAt: doc.lastUpdatedAt,
      comment: doc.comment,
      status: doc.status,
      ...(account
        ? {
            displayName: account.displayName,
            brokerName: account.brokerName ?? '',
            accountLogin: doc.accountLogin ?? account.accountLogin ?? '',
          }
        : {}),
    };
  }

  toPendingRow(accountId: string, doc: StoredPendingOrder): PendingOrderSnapshotRow {
    return {
      accountId,
      ticket: doc.ticket,
      symbol: doc.symbol,
      side: doc.side,
      volume: doc.volume,
      priceOpen: doc.priceOpen,
      stopLoss: doc.stopLoss,
      takeProfit: doc.takeProfit,
      orderType: doc.orderType,
      comment: doc.comment,
      lastUpdatedAt: doc.lastUpdatedAt,
    };
  }
}