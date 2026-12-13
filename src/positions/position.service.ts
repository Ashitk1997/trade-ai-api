import { Inject, Injectable, forwardRef } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { buildPositionDashboard } from './position-dashboard.util';
import { PositionOwnerSnapshotService } from './position-owner-snapshot.service';
import { PositionRepository } from './position.repository';
import { PositionSyncService } from './position-sync.service';

@Injectable()
export class PositionService {
  constructor(
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly repository: PositionRepository,
    private readonly ownerSnapshots: PositionOwnerSnapshotService,
    @Inject(forwardRef(() => PositionSyncService))
    private readonly sync: PositionSyncService,
  ) {}

  async getDashboard(ownerId: string, accountId?: string) {
    await this.ownerSnapshots.getOwnerSnapshot(ownerId, accountId);
    const [positions, pending] = await Promise.all([
      this.repository.listOpenPositions(ownerId, accountId),
      this.repository.listPendingOrders(ownerId, accountId),
    ]);
    const meta = await this.loadAccountMeta(ownerId, accountId);
    return buildPositionDashboard(
      positions.map((row) => ({
        accountId: String(row.accountId),
        side: row.side,
        profit: row.profit,
      })),
      pending.map((row) => ({ accountId: String(row.accountId) })),
      meta,
    );
  }

  async getSnapshot(ownerId: string, accountId: string) {
    const bundle = await this.ownerSnapshots.getOwnerSnapshot(ownerId, accountId);
    return { accountId, ...bundle };
  }

  async getOwnerSnapshot(ownerId: string, accountId?: string) {
    return this.ownerSnapshots.getOwnerSnapshot(ownerId, accountId);
  }

  manualSync(ownerId: string, accountId: string) {
    return this.sync.syncForOwner(ownerId, accountId, 'manual-api');
  }

  ensureAccountOwner(ownerId: string, accountId: string) {
    return this.ownerSnapshots.ensureAccountOwner(ownerId, accountId);
  }

  private async loadAccountMeta(ownerId: string, accountId?: string) {
    const query: Record<string, unknown> = { ownerId: new Types.ObjectId(ownerId) };
    if (accountId) query._id = accountId;
    const accounts = await this.accounts.find(query).select('_id displayName').exec();
    return new Map(accounts.map((row) => [String(row.id), { displayName: row.displayName }]));
  }
}