import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { processHasRole } from '../modules/platform/process-roles';
import { TelegramAuthService } from '../telegram-group-signals/telegram-auth.service';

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

/** How often the API looks for banned users whose last India trade has closed, to remove their broker login. */
const INDIA_SWEEP_MS = 5 * 60_000;

/**
 * A ban stops everything the user has running and disconnects every service: no new trades, alerts, copies or pushes;
 * MT5 accounts disconnected (terminals stopped), the Telegram login signed out, the India broker login removed.
 * Forex trades already open stay at the broker with their own SL/TP. India options have no stop at the broker (the
 * engine keeps it), so the broker login is removed only once the user has no open India trade (checked every 5 min).
 * Nothing is switched back on or reconnected at an unban: the user does it again.
 */
@Injectable()
export class AccountBanService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccountBanService.name);
  private sweepTimer?: ReturnType<typeof setInterval>;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly config: ConfigService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit(): void {
    if (!processHasRole('api')) return;
    this.sweepTimer = setInterval(() => void this.sweepIndiaBrokers(), INDIA_SWEEP_MS);
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.sweepTimer);
  }

  async stopEverything(userId: string): Promise<Record<string, number>> {
    const india = this.india();
    const oid = new Types.ObjectId(userId);
    const stopped: Record<string, number> = {};
    for (const stop of STOPS) {
      const col = (stop.db === 'india' ? india : this.connection).collection(stop.collection);
      const filter = { ownerId: stop.owner === 'objectId' ? oid : userId };
      await this.step(userId, stop.collection, async () => {
        const result = stop.remove ? await col.deleteMany(filter) : await col.updateMany(filter, { $set: stop.set! });
        stopped[stop.collection] = 'deletedCount' in result ? result.deletedCount : result.modifiedCount;
      });
    }
    // India setups not entered yet are cancelled (as the India "stop everything"); a live buy being placed is asked
    // to stop. Waiting alert setups too, so no alert of the user goes out any more.
    await this.step(userId, 'india waiting trades', async () => {
      const trades = india.collection('trades');
      const cancelled = await trades.updateMany(
        { ownerId: userId, status: 'WAITING', liveStep: { $exists: false } }, { $set: { status: 'CANCELLED', exitReason: 'STOPPED' } },
      );
      await trades.updateMany({ ownerId: userId, status: 'WAITING', liveStep: 'ENTERING' }, { $set: { exitRequested: true } });
      stopped.indiaWaitingTrades = cancelled.modifiedCount;
    });
    await this.step(userId, 'india waiting alerts', async () => {
      const result = await india.collection('alert_signals').updateMany(
        { ownerId: userId, status: 'WAITING' }, { $set: { status: 'CANCELLED', exitReason: 'STOPPED' } },
      );
      stopped.indiaWaitingAlerts = result.modifiedCount;
    });
    Object.assign(stopped, await this.disconnectServices(userId));
    return stopped;
  }

  /** MT5 accounts, the Telegram login and the India broker login (now, or after the last open India trade). */
  private async disconnectServices(userId: string): Promise<Record<string, number>> {
    const oid = new Types.ObjectId(userId);
    const done: Record<string, number> = { mt5Disconnected: 0, telegramSignedOut: 0, indiaBrokerRemoved: 0 };

    const accounts = await this.connection.collection('brokerAccounts')
      .find({ ownerId: oid, connectionStatus: { $ne: 'DISCONNECTED' } }, { projection: { _id: 1 } })
      .toArray()
      .catch(() => []);
    const brokers = accounts.length ? this.service(BrokerAccountService) : null;
    for (const account of accounts) {
      await this.step(userId, `MT5 ${String(account._id)}`, async () => {
        if (!brokers) throw new Error('broker service unavailable');
        await brokers.disconnect(userId, String(account._id));
        done.mt5Disconnected += 1;
      });
    }

    const link = await this.connection.collection('telegram_user_links')
      .findOne({ ownerId: oid, status: { $ne: 'disconnected' } }, { projection: { _id: 1 } })
      .catch(() => null);
    if (link) {
      await this.step(userId, 'Telegram', async () => {
        const telegram = this.service(TelegramAuthService);
        if (!telegram) throw new Error('Telegram service unavailable');
        await telegram.disconnect(userId);
        done.telegramSignedOut = 1;
      });
    }

    await this.step(userId, 'India broker', async () => {
      done.indiaBrokerRemoved = (await this.removeIndiaBroker(userId)) ? 1 : 0;
    });
    return done;
  }

  /**
   * The India broker login of a banned user, removed once nothing is open with it (as the user's own disconnect: an
   * open trade, or a live buy still working, needs the login to be closed). False while something is open.
   */
  private async removeIndiaBroker(userId: string): Promise<boolean> {
    const india = this.india();
    const open = await india.collection('trades')
      .findOne({ ownerId: userId, $or: [{ status: 'OPEN' }, { liveStep: { $exists: true } }] }, { projection: { _id: 1 } });
    if (open) return false;
    const { deletedCount } = await india.collection('broker_accounts').deleteMany({ ownerId: userId });
    return deletedCount > 0;
  }

  /** Banned users still holding an India broker login: removed once their last trade has closed. */
  async sweepIndiaBrokers(): Promise<void> {
    try {
      const banned = await this.connection.collection('users').find({ suspended: true }, { projection: { _id: 1 } }).toArray();
      if (!banned.length) return;
      const ids = banned.map((user) => String(user._id));
      const holding = await this.india().collection('broker_accounts').distinct('ownerId', { ownerId: { $in: ids } }) as string[];
      for (const userId of holding) {
        if (await this.removeIndiaBroker(userId)) this.logger.log(`Banned user ${userId}: India broker login removed after the last trade.`);
      }
    } catch (error) {
      this.logger.warn(`India broker sweep for banned users: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private india() {
    return this.connection.useDb(this.config.get<string>('INDIA_DB_NAME')?.trim() || 'trade_ai_india', { useCache: true });
  }

  /** Another module's service, found at run time (the admin module does not import the broker or Telegram modules). */
  private service<T>(type: new (...args: never[]) => T): T | null {
    try {
      return this.moduleRef.get(type, { strict: false });
    } catch {
      return null;
    }
  }

  /** One step of a ban; a failure is logged and the next step still runs. */
  private async step(userId: string, what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.logger.warn(`Ban of ${userId}: ${what} not stopped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
