import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  registerTerminalLifecycle,
  TerminalConnectedEvent,
  TerminalLifecyclePort,
  unregisterTerminalLifecycle,
} from '../../brokers/terminal-lifecycle.port';
import { TerminalSession } from './schemas/terminal-session.schema';
import { TerminalUsageSegment } from './schemas/terminal-usage-segment.schema';

/**
 * Records terminal lifecycle (sessions + connected-time segments).
 * Receives events from BrokerAccountService through the lifecycle port; never throws into it.
 */
@Injectable()
export class TerminalRegistryService implements TerminalLifecyclePort, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TerminalRegistryService.name);

  constructor(
    @InjectModel(TerminalSession.name) private readonly sessions: Model<TerminalSession>,
    @InjectModel(TerminalUsageSegment.name) private readonly segments: Model<TerminalUsageSegment>,
  ) {}

  onModuleInit() {
    registerTerminalLifecycle(this);
  }

  onModuleDestroy() {
    unregisterTerminalLifecycle(this);
  }

  // ── Port (fire-and-forget) ───────────────────────────────────────────────

  onConnected(event: TerminalConnectedEvent): void {
    this.guard('connected', this.recordConnected(event));
  }

  onReleased(event: { accountId: string; terminalId: string }): void {
    this.guard('released', this.recordReleased(event.accountId, event.terminalId, 'released'));
  }

  onUserDisconnected(event: { accountId: string }): void {
    this.guard('user-disconnect', this.recordDesiredDisconnect(event.accountId, 'disconnected', 'user_disconnect'));
  }

  onRemoved(event: { accountId: string }): void {
    this.guard('removed', this.recordDesiredDisconnect(event.accountId, 'disabled', 'account_removed'));
  }

  // ── Recording ────────────────────────────────────────────────────────────

  async recordConnected(event: TerminalConnectedEvent, managedBy?: string): Promise<void> {
    const accountOid = new Types.ObjectId(event.accountId);
    const now = new Date();
    await this.sessions.updateOne(
      { brokerAccountId: accountOid },
      {
        $set: {
          customerId: new Types.ObjectId(event.ownerId),
          mrpcTerminalId: event.terminalId,
          platform: event.platform,
          brokerName: event.brokerName,
          serverName: event.serverName,
          accountLogin: event.accountLogin,
          connectionStatus: 'connected',
          desiredState: 'connected',
          lastConnectedAt: now,
          lastHeartbeatAt: now,
          lastCheckedAt: now,
          reconnectAttempts: 0,
          consecutiveCheckFailures: 0,
          ...(managedBy ? { managedBy } : {}),
        },
        $unset: { lastError: 1, nextReconnectAt: 1 },
      },
      { upsert: true },
    ).exec();
    await this.openSegment(event, now);
  }

  async recordReleased(accountId: string, terminalId: string, reason: string): Promise<void> {
    const accountOid = new Types.ObjectId(accountId);
    const now = new Date();
    await this.closeSegment(accountOid, reason, now, terminalId);
    // Only flip status if this terminal is still the one on record, and the manager is not mid-reconnect.
    await this.sessions.updateOne(
      {
        brokerAccountId: accountOid,
        mrpcTerminalId: terminalId,
        connectionStatus: { $nin: ['reconnecting', 'connecting', 'disabled'] },
      },
      { $set: { connectionStatus: 'disconnected', lastDisconnectedAt: now }, $unset: { mrpcTerminalId: 1 } },
    ).exec();
    await this.sessions.updateOne(
      { brokerAccountId: accountOid, mrpcTerminalId: terminalId },
      { $unset: { mrpcTerminalId: 1 }, $set: { lastDisconnectedAt: now } },
    ).exec();
  }

  async recordDesiredDisconnect(
    accountId: string,
    status: 'disconnected' | 'disabled',
    reason: string,
  ): Promise<void> {
    const accountOid = new Types.ObjectId(accountId);
    const now = new Date();
    await this.closeSegment(accountOid, reason, now);
    await this.sessions.updateOne(
      // A removed account stays `disabled`; a racing user-disconnect write must not revive it.
      status === 'disabled'
        ? { brokerAccountId: accountOid }
        : { brokerAccountId: accountOid, connectionStatus: { $ne: 'disabled' } },
      {
        $set: {
          connectionStatus: status,
          desiredState: 'disconnected',
          lastDisconnectedAt: now,
          reconnectAttempts: 0,
          consecutiveCheckFailures: 0,
        },
        $unset: { mrpcTerminalId: 1, nextReconnectAt: 1 },
      },
    ).exec();
  }

  /** Advance the open segment's lastSeenAt after a healthy check. */
  async touchSegment(accountId: string, terminalId: string, at = new Date()): Promise<void> {
    await this.segments.updateOne(
      { brokerAccountId: new Types.ObjectId(accountId), open: true, mrpcTerminalId: terminalId },
      { $max: { lastSeenAt: at } },
    ).exec();
  }

  private async openSegment(event: TerminalConnectedEvent, at: Date): Promise<void> {
    const accountOid = new Types.ObjectId(event.accountId);
    const current = await this.segments.findOne({ brokerAccountId: accountOid, open: true }).exec();
    if (current && current.mrpcTerminalId === event.terminalId) {
      await this.touchSegment(event.accountId, event.terminalId, at);
      return;
    }
    if (current) await this.closeSegment(accountOid, 'replaced', at);
    try {
      await this.segments.create({
        brokerAccountId: accountOid,
        customerId: new Types.ObjectId(event.ownerId),
        mrpcTerminalId: event.terminalId,
        platform: event.platform,
        startedAt: at,
        lastSeenAt: at,
        open: true,
      });
    } catch (error) {
      // Another process opened the segment first (unique partial index); keep theirs.
      if ((error as { code?: number })?.code !== 11000) throw error;
    }
  }

  private async closeSegment(accountOid: Types.ObjectId, reason: string, at: Date, terminalId?: string) {
    await this.segments.updateOne(
      { brokerAccountId: accountOid, open: true, ...(terminalId ? { mrpcTerminalId: terminalId } : {}) },
      { $set: { open: false, endedAt: at, closedReason: reason } },
    ).exec();
  }

  private guard(what: string, work: Promise<unknown>) {
    work.catch((error) => {
      this.logger.warn(`Terminal registry (${what}) failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
}
