import { processHasRole } from '../modules/platform/process-roles';
import { Inject, Injectable, Logger, NotFoundException, OnModuleInit, forwardRef } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { BrokerAccount, BrokerAccountDocument } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcLiveTicksService } from '../brokers/metarpc-live-ticks.service';
import { MonitoredAccountContext } from './position.types';
import { MrpcWebSocketService } from './mrpc-websocket.service';
import { PositionEventProcessor } from './position-event.processor';
import { PositionGateway } from './position.gateway';
import { PositionRepository } from './position.repository';

function positionMonitorEnabled() {
  return process.env.POSITION_MONITOR_ENABLED !== 'false';
}

@Injectable()
export class PositionSyncService implements OnModuleInit {
  private readonly logger = new Logger(PositionSyncService.name);

  constructor(
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccountDocument>,
    private readonly connections: MetaRpcConnectionService,
    private readonly liveTicks: MetaRpcLiveTicksService,
    private readonly repository: PositionRepository,
    private readonly mrpcWs: MrpcWebSocketService,
    private readonly processor: PositionEventProcessor,
    @Inject(forwardRef(() => PositionGateway))
    private readonly gateway: PositionGateway,
  ) {
    this.mrpcWs.setHandler((stream, data, context) => {
      void this.processor.handleStream(stream, data, context).catch((error) => {
        this.logger.warn(
          `Position stream handler failed (${stream}/${context.accountId}): ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    });
    this.processor.bindReconcile((context, reason) => this.syncAccount(context, reason));
  }

  onModuleInit() {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('api')) return;
    if (!positionMonitorEnabled()) return;
    void this.bootstrapConnectedAccounts();
  }

  async startMonitoringForAccount(accountId: string, reason = 'account-connected') {
    const context = await this.resolveConnectedContext(accountId);
    await this.syncAccount(context, reason);
    this.mrpcWs.attach(context);
    return context;
  }

  async stopMonitoringForAccount(accountId: string) {
    const account = await this.accounts.findById(accountId).exec();
    if (!account?.terminalId) return;
    this.mrpcWs.detach(accountId);
  }

  /** Attach MRPC OnTrade / OnPositionProfit streams for every connected account owned by this user. */
  async ensureMonitorsForOwner(ownerId: string) {
    if (!positionMonitorEnabled()) return;
    const accounts = await this.accounts.find({
      ownerId: new Types.ObjectId(ownerId),
      platform: 'MT5',
      connectionStatus: 'CONNECTED',
      terminalId: { $exists: true, $ne: '' },
    }).exec();
    for (const account of accounts) {
      const context = this.toContext(account);
      if (this.mrpcWs.isAttached(context.accountId)) continue;
      try {
        await this.startMonitoringForAccount(context.accountId, 'owner-ws-connected');
      } catch (error) {
        this.logger.warn(
          `MRPC monitor attach failed for ${context.accountId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  async syncForOwner(ownerId: string, accountId?: string, reason = 'manual-sync') {
    const query: Record<string, unknown> = {
      ownerId: new Types.ObjectId(ownerId),
      platform: 'MT5',
      connectionStatus: 'CONNECTED',
    };
    if (accountId) query._id = accountId;
    const accounts = await this.accounts.find(query).exec();
    const results = [];
    for (const account of accounts) {
      if (!account.terminalId) continue;
      const context = this.toContext(account);
      const snapshot = await this.syncAccount(context, reason);
      this.mrpcWs.attach(context);
      results.push({ accountId: String(account.id), ...snapshot });
    }
    return results;
  }

  async syncAccount(context: MonitoredAccountContext, reason: string) {
    const log = await this.repository.startSyncLog(context.ownerId, context.accountId, context.terminalId, reason);
    try {
      this.connections.invalidateTerminalPositionReads('MT5', context.terminalId);
      const [positions, pending] = await Promise.all([
        this.connections.listPositions('MT5', context.terminalId),
        this.connections.listPendingOrders('MT5', context.terminalId),
      ]);
      const open = await this.repository.reconcilePositionsFromRest(
        context.ownerId,
        context.accountId,
        context.terminalId,
        context.accountLogin,
        positions,
      );
      const pend = await this.repository.reconcilePendingFromRest(
        context.ownerId,
        context.accountId,
        context.terminalId,
        pending,
      );
      await this.repository.completeSyncLog(log._id, 'SUCCESS', {
        openPositions: open.openCount,
        pendingOrders: pend.pendingCount,
      });

      const openRows = await this.repository.listOpenPositions(context.ownerId, context.accountId);
      for (const row of openRows) {
        const symbol = String(row.symbol ?? '').trim();
        if (symbol) this.liveTicks.warmTickStream(context.terminalId, symbol);
      }
      const pendingRows = await this.repository.listPendingOrders(context.ownerId, context.accountId);
      const snapshotPositions = openRows.map((row) =>
        this.repository.toSnapshotRow(context.accountId, row as never, context),
      );
      this.gateway.emitToOwner(context.ownerId, 'positions:snapshot', {
        accountId: context.accountId,
        positions: snapshotPositions,
      });
      for (const row of snapshotPositions) {
        if (row.profit === undefined) continue;
        this.gateway.emitToOwner(context.ownerId, 'positions:profit', {
          accountId: context.accountId,
          ticket: row.ticket,
          profit: row.profit,
          source: 'sync',
          ...(row.priceCurrent !== undefined ? { priceCurrent: row.priceCurrent } : {}),
        });
      }
      this.gateway.emitToOwner(context.ownerId, 'pending-orders:snapshot', {
        accountId: context.accountId,
        orders: pendingRows.map((row) => this.repository.toPendingRow(context.accountId, row as never)),
      });
      this.gateway.emitToOwner(context.ownerId, 'positions:sync', {
        accountId: context.accountId,
        reason,
        openPositions: open.openCount,
        pendingOrders: pend.pendingCount,
        syncedAt: new Date().toISOString(),
      });
      return { openPositions: open.openCount, pendingOrders: pend.pendingCount };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.repository.completeSyncLog(log._id, 'FAILED', { errorMessage: message });
      this.logger.warn(`Position sync failed for ${context.accountId}: ${message}`);
      throw error;
    }
  }

  async bootstrapConnectedAccounts() {
    if (!positionMonitorEnabled()) return;
    const accounts = await this.accounts.find({
      platform: 'MT5',
      connectionStatus: 'CONNECTED',
      terminalId: { $exists: true, $ne: '' },
    }).exec();
    for (const account of accounts) {
      try {
        await this.startMonitoringForAccount(String(account.id), 'bootstrap');
      } catch (error) {
        this.logger.warn(
          `Bootstrap position monitor failed for ${account.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  private async resolveConnectedContext(accountId: string): Promise<MonitoredAccountContext> {
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts.findById(accountId).exec();
    if (!account) throw new NotFoundException('Broker account not found.');
    if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      throw new NotFoundException('Connect the MT5 account before starting position monitoring.');
    }
    return this.toContext(account);
  }

  private toContext(account: BrokerAccountDocument): MonitoredAccountContext {
    return {
      ownerId: String(account.ownerId),
      accountId: String(account.id),
      terminalId: account.terminalId!,
      accountLogin: account.accountLogin,
      displayName: account.displayName,
      brokerName: account.brokerName,
    };
  }
}