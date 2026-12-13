import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { PositionRepository } from './position.repository';

/** Mongo-backed owner snapshots (no sync/gateway dependencies). */
@Injectable()
export class PositionOwnerSnapshotService {
  constructor(
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly repository: PositionRepository,
  ) {}

  ensureAccountOwner(ownerId: string, accountId: string) {
    return this.assertAccountAccess(ownerId, accountId);
  }

  async getOwnerSnapshot(ownerId: string, accountId?: string) {
    await this.assertAccountAccess(ownerId, accountId);
    return this.loadOwnerSnapshot(ownerId, accountId);
  }

  private async assertAccountAccess(ownerId: string, accountId?: string) {
    if (!accountId) return;
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts.findOne({
      _id: accountId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!account) throw new NotFoundException('Broker account not found.');
  }

  private async loadOwnerSnapshot(ownerId: string, accountId?: string) {
    const accountQuery: Record<string, unknown> = { ownerId: new Types.ObjectId(ownerId) };
    if (accountId) accountQuery._id = accountId;
    const accounts = await this.accounts
      .find(accountQuery)
      .select('_id displayName brokerName accountLogin platform connectionStatus')
      .exec();
    const accountById = new Map(accounts.map((row) => [String(row.id), row]));
    // Only accounts live on MT5 right now: a disconnected (or removed) account shows nothing.
    const isLive = (id: unknown) => accountById.get(String(id))?.connectionStatus === 'CONNECTED';

    const [positions, pending] = await Promise.all([
      this.repository.listOpenPositions(ownerId, accountId),
      this.repository.listPendingOrders(ownerId, accountId),
    ]);

    const enrichedPositions = positions.filter((row) => isLive(row.accountId)).map((row) => {
      const aid = String(row.accountId);
      const account = accountById.get(aid);
      return {
        accountId: aid,
        displayName: account?.displayName,
        brokerName: account?.brokerName ?? '',
        accountLogin: row.accountLogin ?? account?.accountLogin ?? '',
        platform: (account?.platform ?? 'MT5') as 'MT4' | 'MT5',
        connectionStatus: account?.connectionStatus ?? 'CONNECTED',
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
      };
    });

    const enrichedPending = pending.filter((row) => isLive(row.accountId)).map((row) => {
      const aid = String(row.accountId);
      const account = accountById.get(aid);
      return {
        accountId: aid,
        displayName: account?.displayName,
        brokerName: account?.brokerName ?? '',
        accountLogin: account?.accountLogin ?? '',
        platform: (account?.platform ?? 'MT5') as 'MT4' | 'MT5',
        connectionStatus: account?.connectionStatus ?? 'CONNECTED',
        ticket: row.ticket,
        symbol: row.symbol,
        side: row.side,
        volume: row.volume,
        priceOpen: row.priceOpen,
        stopLoss: row.stopLoss,
        takeProfit: row.takeProfit,
        orderType: row.orderType,
        comment: row.comment,
        pending: true as const,
      };
    });

    const totalFloatingProfit = enrichedPositions.reduce((sum, row) => sum + (row.profit ?? 0), 0);
    return {
      positions: enrichedPositions,
      pendingOrders: enrichedPending,
      summary: {
        totalPositions: enrichedPositions.length,
        totalFloatingProfit,
        connectedAccounts: accounts.filter((a) => a.connectionStatus === 'CONNECTED').length,
      },
    };
  }
}