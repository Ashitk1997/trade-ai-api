import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PushNotificationService } from '../../notifications/push-notification.service';
import { BrokerRegistry } from '../broker/broker.registry';
import { IndiaAccessService } from '../common/india-access.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock, SESSION_CLOSE } from '../market/session';
import { BrokerAccount, Deployment, Trade } from './schemas';

const CHECK_MS = 5 * 60_000;
/** The worker starts renewing 6 hours before the end, so a token this close to it was not renewed. */
const SOON_MS = 2 * 3_600_000;
/** Must stay below the 14 days that sent reminders are remembered, or an old one would be sent again. */
const ENDED_MS = 4 * 86_400_000;
const FIRST_REMINDER = 8 * 3_600; // 08:00 IST, before the market opens

/**
 * Tells the user once before and once after the broker login ends, while it still matters: a strategy is running or a
 * trade is open, and live prices come from that login. Runs in the API, which owns push notifications. Several API processes are fine: each
 * reminder has a unique key in the database.
 */
@Injectable()
export class TokenReminderService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(TokenReminderService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectModel(BrokerAccount.name, INDIA_CONNECTION) private readonly accounts: Model<BrokerAccount>,
    @InjectModel(Deployment.name, INDIA_CONNECTION) private readonly deployments: Model<Deployment>,
    @InjectModel(Trade.name, INDIA_CONNECTION) private readonly trades: Model<Trade>,
    private readonly brokers: BrokerRegistry,
    private readonly access: IndiaAccessService,
    private readonly push: PushNotificationService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      this.check(Date.now()).catch((error) => this.logger.warn(`Token reminders failed: ${String(error)}`));
    }, CHECK_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** `now` is epoch milliseconds (a parameter so tests can set the clock). */
  async check(now: number): Promise<void> {
    const clock = istClock(now / 1000);
    if (clock.weekday === 0 || clock.weekday === 6) return;
    if (clock.seconds < FIRST_REMINDER || clock.seconds >= SESSION_CLOSE) return;
    const rows = await this.accounts
      .find({ tokenExpiresAt: { $gt: new Date(now - ENDED_MS), $lte: new Date(now + SOON_MS) } })
      .select('ownerId brokerId tokenExpiresAt')
      .lean()
      .exec();
    for (const row of rows) {
      try {
        if ((this.brokers.get(row.brokerId).needsLogin?.() ?? true) && await this.matters(row.ownerId)) this.remind(row, now);
      } catch (error) {
        this.logger.warn(`Token reminder for ${row.ownerId} failed: ${String(error)}`);
      }
    }
  }

  private async matters(ownerId: string): Promise<boolean> {
    if (await this.trades.exists({ ownerId, status: 'OPEN' })) return true;
    if (!(await this.deployments.exists({ ownerId, enabled: true }))) return false;
    return (await this.access.check(ownerId)) === true;
  }

  private remind(account: Pick<BrokerAccount, 'ownerId' | 'brokerId' | 'tokenExpiresAt'>, now: number) {
    const broker = this.brokers.get(account.brokerId).name;
    const ends = account.tokenExpiresAt.getTime();
    const ended = ends <= now;
    const time = new Date(ends).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true,
    });
    this.push.notifyOwner(account.ownerId, {
      kind: ended ? 'error' : 'warn',
      source: 'broker',
      title: ended ? `${broker} login has ended` : `${broker} login ends at ${time}`,
      body: ended
        ? 'India auto trade has stopped checking your strategies and open trades. Open India auto trade and connect again.'
        : 'Open India auto trade and connect again before then, or your strategies and open trades will not be checked.',
      href: '/india-auto-trade',
      dedupKey: `india-login:${ended ? 'ended' : 'soon'}:${ends}`,
    });
  }
}
