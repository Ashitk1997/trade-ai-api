import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { parseEnvBool } from '../../config/parse-env-bool';
import { paged } from '../platform/pagination.dto';
import { TradingAuditLog } from './trading-audit.schema';

export type TradingAuditEntry = {
  actorId: string;
  actorRole?: string;
  action: string;
  accountId?: string;
  params?: unknown;
  body?: unknown;
  outcome: 'success' | 'error';
  statusCode?: number;
  error?: string;
  ip?: string;
  userAgent?: string;
  durationMs?: number;
};

export type TradingAuditQuery = {
  actorId?: string;
  accountId?: string;
  outcome?: 'success' | 'error';
  action?: string;
  from?: Date;
  to?: Date;
};

@Injectable()
export class TradingAuditService {
  private readonly logger = new Logger(TradingAuditService.name);

  constructor(
    @InjectModel(TradingAuditLog.name) private readonly logs: Model<TradingAuditLog>,
    private readonly config: ConfigService,
  ) {}

  /** On by default (bookkeeping only); TRADING_AUDIT_LOG=false turns it off. */
  enabled(): boolean {
    return parseEnvBool(this.config.get<string>('TRADING_AUDIT_LOG'), true);
  }

  /** Fire-and-forget: an audit write never delays or fails the request it describes. */
  record(entry: TradingAuditEntry): void {
    if (!this.enabled() || !isValidObjectId(entry.actorId)) return;
    void this.logs
      .create({
        ...entry,
        actorId: new Types.ObjectId(entry.actorId),
        accountId: entry.accountId && isValidObjectId(entry.accountId) ? new Types.ObjectId(entry.accountId) : undefined,
        error: entry.error?.slice(0, 300),
        userAgent: entry.userAgent?.slice(0, 200),
        ip: entry.ip?.slice(0, 64),
      })
      .catch((error: unknown) => {
        this.logger.warn(`Trading audit write failed for ${entry.action}: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  async list(query: TradingAuditQuery, page: number, limit: number, skip: number) {
    const filter: Record<string, unknown> = {};
    if (query.actorId) filter.actorId = new Types.ObjectId(query.actorId);
    if (query.accountId) filter.accountId = new Types.ObjectId(query.accountId);
    if (query.outcome) filter.outcome = query.outcome;
    if (query.action) filter.action = { $regex: query.action.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    if (query.from || query.to) {
      filter.createdAt = { ...(query.from ? { $gte: query.from } : {}), ...(query.to ? { $lt: query.to } : {}) };
    }
    const [rows, total] = await Promise.all([
      this.logs.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean().exec(),
      this.logs.countDocuments(filter).exec(),
    ]);
    return paged(
      rows.map((row) => ({
        id: String(row._id),
        actorId: String(row.actorId),
        actorRole: row.actorRole ?? null,
        action: row.action,
        accountId: row.accountId ? String(row.accountId) : null,
        params: row.params ?? null,
        body: row.body ?? null,
        outcome: row.outcome,
        statusCode: row.statusCode ?? null,
        error: row.error ?? null,
        durationMs: row.durationMs ?? null,
        createdAt: row.createdAt,
      })),
      total,
      page,
      limit,
    );
  }
}
