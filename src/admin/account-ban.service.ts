import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';

/** Which collections hold a user's running work, and how each is switched off. */
type Stop = { db: 'main' | 'india'; collection: string; owner: 'objectId' | 'string'; set?: Record<string, unknown>; remove?: true };

const STOPS: Stop[] = [
  // Forex
  { db: 'main', collection: 'autoTradeSessions', owner: 'objectId', set: { enabled: false } },
  { db: 'main', collection: 'strategyAssignments', owner: 'objectId', set: { enabled: false } },
  { db: 'main', collection: 'candlestick_strategy_configs', owner: 'objectId', set: { enabled: false } },
  { db: 'main', collection: 'range_strategy_configs', owner: 'objectId', set: { enabled: false } },
  { db: 'main', collection: 'forex_alert_settings', owner: 'string', set: { enabled: false } },
  { db: 'main', collection: 'telegram_user_links', owner: 'objectId', set: { autoTradeEnabled: false } },
  { db: 'main', collection: 'telegram_monitored_groups', owner: 'objectId', set: { enabled: false } },
  { db: 'main', collection: 'fusion_agent_alert_settings', owner: 'string', set: { pushEnabled: false, telegramEnabled: false } },
  // India (own database)
  { db: 'main', collection: 'india_candlestick_configs', owner: 'objectId', set: { enabled: false } },
  { db: 'india', collection: 'deployments', owner: 'string', set: { enabled: false } },
  { db: 'india', collection: 'alert_settings', owner: 'string', set: { enabled: false } },
  // No more push messages to the user's phones and browsers.
  { db: 'main', collection: 'push_devices', owner: 'objectId', remove: true },
];

/**
 * A ban stops everything the user has running: no new trades, alerts, copies or pushes. Trades already open are left
 * to their stop loss and target (the India engine keeps managing them; forex ones keep their broker SL/TP), so no live
 * position is left without care. Nothing is switched back on at an unban: the user starts again.
 */
@Injectable()
export class AccountBanService {
  private readonly logger = new Logger(AccountBanService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly config: ConfigService,
  ) {}

  async stopEverything(userId: string): Promise<Record<string, number>> {
    const india = this.connection.useDb(this.config.get<string>('INDIA_DB_NAME')?.trim() || 'trade_ai_india', { useCache: true });
    const oid = new Types.ObjectId(userId);
    const stopped: Record<string, number> = {};
    for (const stop of STOPS) {
      const col = (stop.db === 'india' ? india : this.connection).collection(stop.collection);
      const filter = { ownerId: stop.owner === 'objectId' ? oid : userId };
      try {
        const result = stop.remove ? await col.deleteMany(filter) : await col.updateMany(filter, { $set: stop.set! });
        stopped[stop.collection] = 'deletedCount' in result ? result.deletedCount : result.modifiedCount;
      } catch (error) {
        this.logger.warn(`Ban of ${userId}: ${stop.collection} not stopped: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return stopped;
  }
}
