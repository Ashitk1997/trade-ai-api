import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccount } from '../../brokers/broker-account.schema';
import { BrokerAccountService } from '../../brokers/broker-account.service';
import { MetaRpcConnectionService } from '../../brokers/metarpc-connection.service';
import { MetaRpcTerminalNotFoundError } from '../../brokers/metarpc.types';
import { parseEnvBool } from '../../config/parse-env-bool';
import { computeBackoffMs } from '../platform/backoff';
import { Lease, LeaseLockService } from '../platform/lease-lock.service';
import { ProcessRolesService } from '../platform/platform.module';
import { TerminalSession, TerminalSessionDocument } from './schemas/terminal-session.schema';
import {
  decideOnObservation,
  isAuthFailure,
  shouldReconnect,
  TerminalObservation,
  TerminalPolicy,
  TerminalSnapshot,
} from './terminal-state';
import { TerminalRegistryService } from './terminal-registry.service';

const LEADER_KEY = 'terminal-manager:leader';

type AccountRow = {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  platform: 'MT4' | 'MT5';
  brokerName: string;
  serverName: string;
  accountLogin: string;
  terminalId?: string;
  connectionStatus: string;
  keepSession: boolean;
  enabled: boolean;
};

export type TerminalManagerState = {
  enabled: boolean;
  roleAssigned: boolean;
  autoReconnect: boolean;
  isLeader: boolean;
  processId: string;
  lastPassStartedAt?: string;
  lastPassDurationMs?: number;
  lastPassError?: string;
  lastPass?: { accounts: number; checked: number; healthy: number; released: number; reconnectAttempts: number; reconnected: number };
};

/**
 * Keeps broker-account terminals online.
 *
 * - Runs only when TERMINAL_MANAGER_ENABLED=true and this process has the `terminal-manager` role.
 * - Exactly one process (the lease holder) runs the pass; the lease is renewed before every
 *   reconnect, so a process that lost leadership stops before opening a terminal.
 * - BrokerAccountService.connect() additionally claims the account atomically (CONNECTING), so two
 *   processes can never open two terminals for the same account.
 * - Auto re-login (TERMINAL_AUTO_RECONNECT=true) uses exponential backoff with jitter, never retries
 *   authentication failures, and only acts while the customer's desired state is `connected`.
 * - Never disconnects a terminal on its own initiative (subscription expiry included).
 */
@Injectable()
export class TerminalManagerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TerminalManagerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;
  private lease?: Lease;
  private readonly state: TerminalManagerState;

  private readonly intervalMs: number;
  private readonly leaseTtlMs: number;
  private readonly checkConcurrency: number;
  private readonly policy: TerminalPolicy;
  private readonly backoff: { baseMs: number; maxMs: number };

  constructor(
    private readonly config: ConfigService,
    private readonly roles: ProcessRolesService,
    private readonly locks: LeaseLockService,
    private readonly registry: TerminalRegistryService,
    private readonly brokers: BrokerAccountService,
    private readonly connections: MetaRpcConnectionService,
    @InjectModel(TerminalSession.name) private readonly sessions: Model<TerminalSession>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
  ) {
    this.intervalMs = this.num('TERMINAL_MANAGER_INTERVAL_MS', 30_000, 5_000);
    this.leaseTtlMs = Math.max(this.intervalMs * 3, 30_000);
    this.checkConcurrency = this.num('TERMINAL_MANAGER_CHECK_CONCURRENCY', 4, 1);
    this.policy = {
      autoReconnect: parseEnvBool(this.config.get<string>('TERMINAL_AUTO_RECONNECT'), false),
      maxReconnectAttempts: this.num('TERMINAL_RECONNECT_MAX_ATTEMPTS', 20, 1),
      maxTransientFailures: this.num('TERMINAL_MAX_TRANSIENT_FAILURES', 5, 1),
    };
    this.backoff = {
      baseMs: this.num('TERMINAL_RECONNECT_BASE_MS', 15_000, 1_000),
      maxMs: this.num('TERMINAL_RECONNECT_MAX_MS', 30 * 60_000, 5_000),
    };
    this.state = {
      enabled: parseEnvBool(this.config.get<string>('TERMINAL_MANAGER_ENABLED'), false),
      roleAssigned: this.roles.has('terminal-manager'),
      autoReconnect: this.policy.autoReconnect,
      isLeader: false,
      processId: this.locks.ownerId,
    };
  }

  onModuleInit() {
    if (!this.state.enabled || !this.state.roleAssigned) return;
    this.logger.log(
      `Terminal manager active (interval ${this.intervalMs} ms, auto-reconnect ${this.policy.autoReconnect ? 'on' : 'off'}).`,
    );
    const first = setTimeout(() => void this.tick(), 10_000);
    first.unref();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.lease) {
      try {
        await this.locks.release(this.lease);
      } catch {
        /* lease expires on its own */
      }
    }
  }

  getState(): TerminalManagerState {
    return { ...this.state, lastPass: this.state.lastPass ? { ...this.state.lastPass } : undefined };
  }

  /** One manager pass. Public for operations and tests; guarded against overlap. */
  async tick(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    const started = Date.now();
    this.state.lastPassStartedAt = new Date(started).toISOString();
    try {
      if (!(await this.holdLeadership())) return;
      this.state.lastPass = await this.pass();
      this.state.lastPassError = undefined;
    } catch (error) {
      this.state.lastPassError = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Terminal manager pass failed: ${this.state.lastPassError}`);
    } finally {
      this.state.lastPassDurationMs = Date.now() - started;
      this.running = false;
    }
  }

  private async holdLeadership(): Promise<boolean> {
    if (this.lease && (await this.locks.renew(this.lease, this.leaseTtlMs))) {
      this.state.isLeader = true;
      return true;
    }
    this.lease = (await this.locks.tryAcquire(LEADER_KEY, this.leaseTtlMs)) ?? undefined;
    this.state.isLeader = Boolean(this.lease);
    if (this.lease) this.logger.log(`Terminal manager leadership acquired (token ${this.lease.token}).`);
    return this.state.isLeader;
  }

  private async pass() {
    const stats = { accounts: 0, checked: 0, healthy: 0, released: 0, reconnectAttempts: 0, reconnected: 0 };
    const accounts = (await this.accounts
      .find({})
      .select('ownerId platform brokerName serverName accountLogin terminalId connectionStatus keepSession enabled')
      .limit(5_000)
      .lean()
      .exec()) as unknown as AccountRow[];
    stats.accounts = accounts.length;
    const sessions = await this.sessions.find({}).limit(5_000).exec();
    const byAccount = new Map(sessions.map((row) => [String(row.brokerAccountId), row]));

    await this.syncRegistry(accounts, byAccount);

    // 1. Health-check every account that holds a terminal.
    const live = accounts.filter((row) => row.connectionStatus === 'CONNECTED' && row.terminalId);
    await mapWithConcurrency(live, this.checkConcurrency, async (row) => {
      if (this.stopped) return;
      stats.checked += 1;
      const session = byAccount.get(String(row._id));
      if (!session) return;
      const observation = await this.observe(row);
      const decision = decideOnObservation(this.snapshot(row, session), observation, this.policy);
      const now = new Date();
      const patch: Record<string, unknown> = {
        connectionStatus: decision.connectionStatus,
        consecutiveCheckFailures: decision.consecutiveCheckFailures,
        lastCheckedAt: now,
        managedBy: this.locks.ownerId,
      };
      if (decision.heartbeat) {
        stats.healthy += 1;
        patch.lastHeartbeatAt = now;
        await this.registry.touchSegment(String(row._id), row.terminalId!, now);
        await this.brokers.markSessionHealthy(String(row._id));
      }
      if (decision.resetAttempts) patch.reconnectAttempts = 0;
      if (decision.error) patch.lastError = decision.error.slice(0, 300);
      if (decision.reconnect) patch.nextReconnectAt = now;
      await this.sessions.updateOne({ _id: session._id }, { $set: patch }).exec();
      if (decision.releaseTerminal) {
        stats.released += 1;
        this.logger.warn(`Terminal for account ${row._id} is gone (${observation.kind}); releasing it.`);
        await this.brokers.markSessionLost(String(row._id), decision.error ?? 'Terminal session expired; connect again.');
        // markSessionLost → registry.onReleased resets status to disconnected unless reconnecting.
        if (decision.reconnect) {
          await this.sessions.updateOne({ _id: session._id }, { $set: { connectionStatus: 'reconnecting' } }).exec();
        }
      }
    });

    // 2. Re-login accounts the customer wants online but that hold no terminal.
    if (this.policy.autoReconnect) {
      const fresh = await this.accounts
        .find({ _id: { $in: accounts.map((row) => row._id) } })
        .select('ownerId platform brokerName serverName accountLogin terminalId connectionStatus keepSession enabled')
        .lean()
        .exec() as unknown as AccountRow[];
      const due = await this.sessions.find({
        desiredState: 'connected',
        connectionStatus: { $in: ['disconnected', 'reconnecting', 'error'] },
        $or: [{ nextReconnectAt: { $exists: false } }, { nextReconnectAt: { $lte: new Date() } }],
      }).limit(500).exec();
      const accountById = new Map(fresh.map((row) => [String(row._id), row]));
      for (const session of due) {
        if (this.stopped) break;
        const account = accountById.get(String(session.brokerAccountId));
        if (!account || account.terminalId) continue;
        if (!['DISCONNECTED', 'UNKNOWN'].includes(account.connectionStatus)) continue;
        if (!shouldReconnect(this.snapshot(account, session), this.policy)) continue;
        // Re-check leadership right before opening a terminal (billable side effect).
        if (!this.lease || !(await this.locks.renew(this.lease, this.leaseTtlMs))) {
          this.state.isLeader = false;
          this.logger.warn('Terminal manager lost leadership; stopping reconnects for this pass.');
          break;
        }
        stats.reconnectAttempts += 1;
        if (await this.reconnect(account, session)) stats.reconnected += 1;
      }
    }
    return stats;
  }

  /** Create sessions for accounts that predate the registry; mark removed/disabled accounts. */
  private async syncRegistry(accounts: AccountRow[], byAccount: Map<string, TerminalSessionDocument>) {
    const seen = new Set<string>();
    for (const row of accounts) {
      const id = String(row._id);
      seen.add(id);
      const session = byAccount.get(id);
      if (!session && row.connectionStatus === 'CONNECTED' && row.terminalId) {
        await this.registry.recordConnected({
          accountId: id,
          ownerId: String(row.ownerId),
          terminalId: row.terminalId,
          platform: row.platform,
          brokerName: row.brokerName,
          serverName: row.serverName,
          accountLogin: row.accountLogin,
        }, this.locks.ownerId);
        const created = await this.sessions.findOne({ brokerAccountId: row._id }).exec();
        if (created) byAccount.set(id, created);
        continue;
      }
      if (session && !row.enabled && session.connectionStatus !== 'disabled') {
        await this.sessions.updateOne({ _id: session._id }, { $set: { connectionStatus: 'disabled' } }).exec();
        session.connectionStatus = 'disabled';
      }
      // Account lost its terminal through another path (manual call, order error) while we thought it was live.
      if (session && session.mrpcTerminalId && !row.terminalId) {
        await this.registry.recordReleased(id, session.mrpcTerminalId, 'released_external');
      }
    }
    for (const [id, session] of byAccount) {
      if (!seen.has(id) && session.connectionStatus !== 'disabled') {
        await this.registry.recordDesiredDisconnect(id, 'disabled', 'account_missing');
      }
    }
  }

  private async observe(row: AccountRow): Promise<TerminalObservation> {
    try {
      const health = await this.connections.checkConnect(row.platform, row.terminalId!);
      if (health.isAlive && health.terminalIsConnectedToMtServer) return { kind: 'healthy' };
      return { kind: 'unhealthy', error: health.errorMessage?.trim() || undefined };
    } catch (error) {
      if (error instanceof MetaRpcTerminalNotFoundError) return { kind: 'not_found' };
      return { kind: 'check_failed', error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async reconnect(account: AccountRow, session: TerminalSessionDocument): Promise<boolean> {
    const accountId = String(account._id);
    await this.sessions.updateOne(
      { _id: session._id },
      { $set: { connectionStatus: 'reconnecting', managedBy: this.locks.ownerId } },
    ).exec();
    try {
      // Reuses the customer connect path: atomic CONNECTING claim, health verification, old terminal cleanup.
      await this.brokers.connect(String(account.ownerId), accountId);
      this.logger.log(`Re-login succeeded for account ${accountId}.`);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const attempts = (session.reconnectAttempts ?? 0) + 1;
      const auth = isAuthFailure(message);
      const exhausted = attempts >= this.policy.maxReconnectAttempts;
      const delay = computeBackoffMs(attempts, { ...this.backoff, jitterRatio: 0.5 });
      await this.sessions.updateOne(
        { _id: session._id },
        {
          $set: {
            connectionStatus: auth || exhausted ? 'error' : 'reconnecting',
            reconnectAttempts: attempts,
            nextReconnectAt: new Date(Date.now() + delay),
            lastError: (auth ? `Login rejected; not retrying until the customer reconnects. ${message}` : message).slice(0, 300),
          },
        },
      ).exec();
      this.logger.warn(
        `Re-login failed for account ${accountId} (attempt ${attempts}${auth ? ', auth failure' : ''}): ${message}`,
      );
      return false;
    }
  }

  private snapshot(row: AccountRow, session: TerminalSessionDocument): TerminalSnapshot {
    return {
      connectionStatus: session.connectionStatus,
      desiredState: session.desiredState,
      reconnectAttempts: session.reconnectAttempts ?? 0,
      consecutiveCheckFailures: session.consecutiveCheckFailures ?? 0,
      accountEnabled: row.enabled !== false,
      authFailure: session.connectionStatus === 'error' && isAuthFailure(session.lastError),
    };
  }

  private num(key: string, fallback: number, min: number): number {
    const raw = Number(this.config.get<string>(key));
    return Number.isFinite(raw) && raw >= min ? Math.floor(raw) : fallback;
  }
}

async function mapWithConcurrency<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      try {
        await worker(item);
      } catch (error) {
        // One terminal's failure must not stop the pass for the others.
        new Logger('TerminalManagerService').warn(
          `Terminal check failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, run));
}
