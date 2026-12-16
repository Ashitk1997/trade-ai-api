import { Injectable, Optional } from '@nestjs/common';
import { SymbolAccessService } from '../symbols/symbol-access.service';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AutoTradeSession } from '../auto-trade/auto-trade.schema';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { TelegramIngestedSignal } from '../telegram-group-signals/schemas/telegram-ingested-signal.schema';
import { NotificationRead } from './schemas/notification-read.schema';
import { PushNotificationLog } from './schemas/push-notification-log.schema';
import type { NotificationFeedResponse, NotificationItem, NotificationKind } from './notification.types';

type WithTimestamps = { updatedAt?: Date; createdAt?: Date };

function isoAt(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

/** A logged signal alert (not a trade update) of a switched-off symbol. The log has no symbol: read it from the key or title. */
export function isHiddenSignalPush(
  row: { source: string; title: string; dedupKey?: string },
  visible: (symbol: string) => boolean,
): boolean {
  if (row.source === 'fusion-agent') {
    const symbol = /^fusion-agent:[^:]+:([^:]+):/.exec(row.dedupKey ?? '')?.[1];
    return symbol !== undefined && !visible(symbol);
  }
  const signal = /^TG signal(?: rejected)? · (\S+)$/.exec(row.title)?.[1];
  return row.source === 'telegram-signal' && signal !== undefined && !visible(signal);
}

@Injectable()
export class NotificationsService {
  constructor(
    @InjectModel(AutoTradeSession.name) private readonly sessions: Model<AutoTradeSession>,
    @InjectModel(BrokerAccount.name) private readonly brokers: Model<BrokerAccount>,
    @InjectModel(TelegramIngestedSignal.name) private readonly tgSignals: Model<TelegramIngestedSignal>,
    @InjectModel(NotificationRead.name) private readonly reads: Model<NotificationRead>,
    @InjectModel(PushNotificationLog.name) private readonly pushLogs: Model<PushNotificationLog>,
    @Optional() private readonly symbolAccess?: SymbolAccessService,
  ) {}

  async markRead(ownerId: string, ids: string[]): Promise<{ ok: true; marked: number }> {
    const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))].slice(0, 200);
    if (unique.length === 0) return { ok: true, marked: 0 };
    const ownerOid = new Types.ObjectId(ownerId);
    const now = new Date();
    await this.reads.bulkWrite(
      unique.map((itemId) => ({
        updateOne: {
          filter: { ownerId: ownerOid, itemId },
          update: { $set: { ownerId: ownerOid, itemId, readAt: now } },
          upsert: true,
        },
      })),
    );
    return { ok: true, marked: unique.length };
  }

  async feed(ownerId: string, limitRaw?: number): Promise<NotificationFeedResponse> {
    const limit = Math.min(100, Math.max(1, Number.isFinite(limitRaw) ? Number(limitRaw) : 50));
    const owner = new Types.ObjectId(ownerId);
    const items: NotificationItem[] = [];
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    // Signal alerts follow My symbols. Trade updates (trailing SL, closes, errors of real orders) always show.
    const visible = this.symbolAccess ? await this.symbolAccess.visibleTo(ownerId) : () => true;

    const pushRows = await this.pushLogs
      .find({ ownerId: owner, createdAt: { $gte: since } })
      .sort({ createdAt: -1 })
      .limit(limit * 2)
      .lean();

    for (const row of pushRows) {
      if (isHiddenSignalPush(row, visible)) continue;
      const at = isoAt((row as WithTimestamps).createdAt);
      items.push({
        id: `push:log:${String(row._id)}`,
        kind: row.kind,
        source: row.source,
        title: row.title,
        body: row.body,
        at,
        href: row.href,
      });
    }

    const sessions = await this.sessions
      .find({ ownerId: owner })
      .select('symbol strategyId lastError lastRunAt updatedAt activityLog')
      .lean();

    for (const session of sessions) {
      const sessionId = String(session._id);
      if (typeof session.lastError === 'string' && session.lastError.trim()) {
        items.push({
          id: `auto-trade:lastError:${sessionId}`,
          kind: 'error',
          source: 'auto-trade',
          title: `Auto-trade · ${session.symbol}`,
          body: session.lastError.trim(),
          at: isoAt(session.lastRunAt ?? (session as WithTimestamps).updatedAt),
          href: '/auto-trade',
        });
      }

      const log = Array.isArray(session.activityLog) ? session.activityLog : [];
      for (const entry of log.slice(-24)) {
        if (!entry || typeof entry.message !== 'string') continue;
        const kind = entry.kind;
        if (kind !== 'ERROR' && kind !== 'STOP') {
          if (kind !== 'INFO' || !/error|fail|reject|invalid|paused|disconnect/i.test(entry.message)) continue;
        }
        const severity: NotificationKind =
          kind === 'ERROR' ? 'error' : kind === 'STOP' ? 'warn' : 'info';
        items.push({
          id: `auto-trade:log:${sessionId}:${isoAt(entry.at)}:${kind}`,
          kind: severity,
          source: 'auto-trade',
          title: `Auto-trade ${kind.toLowerCase()}`,
          body: `${session.symbol} — ${entry.message.trim().slice(0, 220)}`,
          at: isoAt(entry.at),
          href: '/auto-trade',
        });
      }
    }

    const brokerRows = await this.brokers
      .find({
        ownerId: owner,
        $or: [
          { connectionStatus: { $in: ['DISCONNECTED', 'DEGRADED', 'UNKNOWN'] } },
          { lastConnectionError: { $exists: true, $ne: '' } },
        ],
      })
      .select('displayName brokerName accountLogin connectionStatus lastConnectionError updatedAt')
      .lean();

    for (const row of brokerRows) {
      const label =
        (row.displayName?.trim() || row.brokerName?.trim() || 'Broker') +
        (row.accountLogin ? ` · ${row.accountLogin}` : '');
      if (row.connectionStatus !== 'CONNECTED') {
        const body =
          row.lastConnectionError?.trim() ||
          `Terminal status is ${row.connectionStatus}. Connect again from broker accounts.`;
        items.push({
          id: `broker:status:${String(row._id)}`,
          kind: row.connectionStatus === 'DEGRADED' ? 'warn' : 'error',
          source: 'broker',
          title: label,
          body,
          at: isoAt((row as WithTimestamps).updatedAt),
          href: '/brokers/accounts',
        });
      } else if (row.lastConnectionError?.trim()) {
        items.push({
          id: `broker:warn:${String(row._id)}`,
          kind: 'warn',
          source: 'broker',
          title: label,
          body: row.lastConnectionError.trim(),
          at: isoAt((row as WithTimestamps).updatedAt),
          href: '/brokers/accounts',
        });
      }
    }

    const signals = await this.tgSignals
      .find({ ownerId: owner, createdAt: { $gte: since } })
      .sort({ createdAt: -1 })
      .limit(40)
      .select('status rejectReason tradeExecutionError createdAt payload tradeExecutions')
      .lean();

    for (const sig of signals) {
      const payload = sig.payload as { direction?: string; side?: string; symbol?: string } | undefined;
      const side = payload?.direction ?? payload?.side;
      const symbol = payload?.symbol ?? 'Signal';
      const executions = Array.isArray(sig.tradeExecutions) ? sig.tradeExecutions : [];
      for (const ex of executions) {
        const row = ex as {
          tradeTicket?: number;
          trailSlLastNotifiedAt?: Date;
          trailSlLastPrice?: number;
          trailSlPrevPrice?: number;
        };
        if (!row.trailSlLastNotifiedAt || row.trailSlLastPrice === undefined) continue;
        const trailAt = isoAt(row.trailSlLastNotifiedAt);
        if (new Date(trailAt).getTime() < since.getTime()) continue;
        const prevSl =
          row.trailSlPrevPrice !== undefined && row.trailSlPrevPrice > 0
            ? row.trailSlPrevPrice
            : undefined;
        const nextSl = row.trailSlLastPrice;
        items.push({
          id: `tg:trail:${String(sig._id)}:${row.tradeTicket ?? 0}:${trailAt}`,
          kind: 'success',
          source: 'telegram-signal',
          title: `${symbol} · SL trail`,
          body:
            prevSl !== undefined
              ? `Stop loss ha ${nextSl} price la trail zala ahe (adhic ${prevSl}). ${side ?? 'Trade'} #${row.tradeTicket ?? '—'}`
              : `Stop loss ha ${nextSl} price la trail zala ahe. ${side ?? 'Trade'} #${row.tradeTicket ?? '—'}`,
          at: trailAt,
          href: '/telegram-group-signals',
        });
      }
      if (executions.length === 0 && !visible(symbol)) continue;
      const at = isoAt((sig as WithTimestamps).createdAt);
      if (sig.status === 'REJECTED') {
        items.push({
          id: `tg:reject:${String(sig._id)}`,
          kind: 'warn',
          source: 'telegram-signal',
          title: `TG signal rejected · ${symbol}`,
          body: (sig.rejectReason ?? 'Could not parse or use this message.').slice(0, 220),
          at,
          href: '/telegram-group-signals',
        });
      } else if (sig.tradeExecutionError?.trim()) {
        items.push({
          id: `tg:exec:${String(sig._id)}`,
          kind: 'error',
          source: 'telegram-signal',
          title: `TG trade error · ${symbol}`,
          body: sig.tradeExecutionError.trim().slice(0, 220),
          at,
          href: '/telegram-group-signals',
        });
      } else if (sig.status === 'RECEIVED' || sig.status === 'NOTIFIED') {
        items.push({
          id: `tg:ok:${String(sig._id)}`,
          kind: 'success',
          source: 'telegram-signal',
          title: `TG signal · ${symbol}`,
          body: `${sig.status}${side ? ` · ${side}` : ''}`,
          at,
          href: '/telegram-group-signals',
        });
      }
    }

    items.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
    const seen = new Set<string>();
    const deduped: NotificationItem[] = [];
    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      deduped.push(item);
      if (deduped.length >= limit) break;
    }

    const itemIds = deduped.map((row) => row.id);
    const readRows = itemIds.length
      ? await this.reads
          .find({ ownerId: owner, itemId: { $in: itemIds } })
          .select('itemId')
          .lean()
      : [];
    const readSet = new Set(readRows.map((row) => row.itemId));
    const withRead = deduped.map((row) => ({
      ...row,
      read: readSet.has(row.id),
    }));

    const unreadCount = withRead.filter(
      (row) => (row.kind === 'error' || row.kind === 'warn') && !row.read,
    ).length;

    return {
      items: withRead,
      unreadCount,
      fetchedAt: new Date().toISOString(),
    };
  }
}