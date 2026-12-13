import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { paged } from '../platform/pagination.dto';
import { TerminalSession, TerminalSessionDocument } from './schemas/terminal-session.schema';
import { TerminalUsageSegment } from './schemas/terminal-usage-segment.schema';
import { TerminalManagerService } from './terminal-manager.service';
import { parseMonthKey, sumUsageMs, utcMonthWindow } from './terminal-usage.util';

const STATUSES = ['connecting', 'connected', 'disconnected', 'reconnecting', 'error', 'disabled'] as const;

@Injectable()
export class TerminalsService {
  constructor(
    @InjectModel(TerminalSession.name) private readonly sessions: Model<TerminalSession>,
    @InjectModel(TerminalUsageSegment.name) private readonly segments: Model<TerminalUsageSegment>,
    private readonly manager: TerminalManagerService,
  ) {}

  /** Sessions owned by one customer, with connected time for the current month. */
  async listForCustomer(customerId: string, page: number, limit: number, skip: number) {
    const filter = { customerId: new Types.ObjectId(customerId) };
    return this.list(filter, page, limit, skip);
  }

  async listForAdmin(
    query: { status?: string; customerId?: string },
    page: number,
    limit: number,
    skip: number,
  ) {
    const filter: Record<string, unknown> = {};
    if (query.status) {
      if (!(STATUSES as readonly string[]).includes(query.status)) {
        throw new BadRequestException(`status must be one of: ${STATUSES.join(', ')}`);
      }
      filter.connectionStatus = query.status;
    }
    if (query.customerId) {
      if (!isValidObjectId(query.customerId)) throw new BadRequestException('customerId is invalid.');
      filter.customerId = new Types.ObjectId(query.customerId);
    }
    return this.list(filter, page, limit, skip);
  }

  async statusSummary(customerId?: string) {
    const match = customerId ? { customerId: new Types.ObjectId(customerId) } : {};
    const rows = await this.sessions.aggregate<{ _id: string; count: number }>([
      { $match: match },
      { $group: { _id: '$connectionStatus', count: { $sum: 1 } } },
    ]).exec();
    const counts = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<string, number>;
    let total = 0;
    for (const row of rows) {
      counts[row._id] = row.count;
      total += row.count;
    }
    const manager = this.manager.getState();
    return {
      total,
      counts,
      manager: customerId
        ? { enabled: manager.enabled, autoReconnect: manager.autoReconnect }
        : manager,
    };
  }

  private async list(filter: Record<string, unknown>, page: number, limit: number, skip: number) {
    const [rows, total] = await Promise.all([
      this.sessions.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).exec(),
      this.sessions.countDocuments(filter).exec(),
    ]);
    const { year, month, key } = parseMonthKey(undefined);
    const window = utcMonthWindow(year, month);
    const segments = rows.length === 0 ? [] : await this.segments.find({
      brokerAccountId: { $in: rows.map((row) => row.brokerAccountId) },
      startedAt: { $lt: window.to },
      $or: [{ open: true }, { endedAt: { $gte: window.from } }],
    }).lean().exec();
    const byAccount = new Map<string, typeof segments>();
    for (const segment of segments) {
      const id = String(segment.brokerAccountId);
      byAccount.set(id, [...(byAccount.get(id) ?? []), segment]);
    }
    const items = rows.map((row) => this.toPublic(row, {
      month: key,
      connectedMs: sumUsageMs(byAccount.get(String(row.brokerAccountId)) ?? [], window.from, window.to),
    }));
    return paged(items, total, page, limit);
  }

  private toPublic(row: TerminalSessionDocument, usage: { month: string; connectedMs: number }) {
    return {
      id: row.id as string,
      customerId: String(row.customerId),
      brokerAccountId: String(row.brokerAccountId),
      mrpcTerminalId: row.mrpcTerminalId ?? null,
      platform: row.platform,
      brokerName: row.brokerName,
      serverName: row.serverName ?? null,
      accountLogin: row.accountLogin,
      connectionStatus: row.connectionStatus,
      desiredState: row.desiredState,
      lastConnectedAt: row.lastConnectedAt ?? null,
      lastDisconnectedAt: row.lastDisconnectedAt ?? null,
      lastHeartbeatAt: row.lastHeartbeatAt ?? null,
      lastError: row.lastError ?? null,
      reconnectAttempts: row.reconnectAttempts ?? 0,
      nextReconnectAt: row.nextReconnectAt ?? null,
      usage: { month: usage.month, connectedHours: Math.round((usage.connectedMs / 3_600_000) * 100) / 100 },
    };
  }
}
