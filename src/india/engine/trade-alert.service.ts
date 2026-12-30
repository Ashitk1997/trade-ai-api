import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PushNotificationService } from '../../notifications/push-notification.service';
import type { NotificationKind } from '../../notifications/notification.types';
import { INDIA_CONNECTION } from '../india-database.module';
import { premiumLevels } from './positions';
import { findStrategy } from '../strategy/strategy.registry';
import { PART_LABEL } from './part-exits';
import { Trade } from './schemas';

const CHECK_MS = 5_000;
/** An event older than this is not announced any more, for example after the API was down. */
const RECENT_MS = 2 * 60_000;

const EXIT_TITLE: Record<string, string> = {
  TARGET: 'Target hit', CONVERSION: 'Closed at the conversion line', BASE: 'Closed at the base line', CLOUD: 'Cloud exit', STOP_LOSS: 'Stop loss hit', BREAKEVEN: 'Breakeven hit', TRAILING_STOP: 'Trailing SL hit', SQUARE_OFF: 'Closed at 3:15', MANUAL: 'Closed by you',
  LATE_SQUARE_OFF: 'Closed late', EXPIRED_NO_PRICE: 'Expired without a price',
};
/** A live setup that was to be bought and was not. */
const NOT_BOUGHT: Record<string, string> = {
  ORDER_REJECTED: 'Order refused', NOT_FILLED: 'Order not filled', LIVE_BLOCKED: 'Order not sent',
};
const rupees = (value: number) => `${value < 0 ? '-' : '+'}₹${Math.abs(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Entry and exit notifications of India paper trades. Runs in the API, which owns push notifications, and
 * reads what the worker wrote. Each event has a unique key, so restarts and several API processes send it once.
 */
@Injectable()
export class TradeAlertService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(TradeAlertService.name);
  private readonly sent = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectModel(Trade.name, INDIA_CONNECTION) private readonly trades: Model<Trade>,
    private readonly push: PushNotificationService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      this.check(Date.now()).catch((error) => this.logger.warn(`Trade alerts failed: ${String(error)}`));
    }, CHECK_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async check(now: number): Promise<void> {
    const since = new Date(now - RECENT_MS);
    for (const [key, at] of this.sent) if (at < since.getTime()) this.sent.delete(key);
    const rows = await this.trades
      .find({ $or: [{ entryAt: { $gt: since } }, { target1At: { $gt: since } }, { 'partSales.at': { $gt: since } }, { exitAt: { $gt: since } },
        { mode: 'LIVE', status: 'CANCELLED', exitReason: { $in: Object.keys(NOT_BOUGHT) }, exitRequested: { $ne: true }, updatedAt: { $gt: since } }] })
      .lean<Array<Trade & { _id: unknown; updatedAt: Date }>>().exec();
    for (const trade of rows) {
      const id = String(trade._id);
      if (trade.status === 'CANCELLED') {
        this.send(trade, `${id}:refused`, trade.updatedAt, 'error',
          `${NOT_BOUGHT[trade.exitReason ?? '']}: ${trade.underlying} ${trade.side === 'BUY' ? 'CE' : 'PE'}`,
          `${findStrategy(trade.strategyId)?.name ?? trade.strategyId}, live, nothing was bought. ${trade.liveError ?? ''}`.trim());
        continue;
      }
      const label = trade.mode === 'LIVE' ? 'Live trade' : 'Paper trade';
      const premiums = premiumLevels(trade, now);
      const about = (premium?: number) => (premium === undefined ? '' : ` (≈ ₹${premium})`);
      const levels = `Index entry ${trade.spotEntry}, SL ${trade.spotStop}${about(trade.target1Done || trade.trailStop !== undefined ? undefined : premiums.premiumStop)}, `
        + (findStrategy(trade.strategyId)?.flips ? `${trade.spotTarget1 === undefined ? '' : `TP1 ${trade.spotTarget1}${about(premiums.premiumTarget1)}, `}target: ${trade.spotTarget === undefined ? '' : `${trade.spotTarget}${about(premiums.premiumTarget)} or `}the opposite cross of the cloud`
          : trade.spotTarget === undefined ? 'sold by lots at the conversion line and base line, the rest at the cloud'
          : trade.spotTarget1 === undefined ? `target ${trade.spotTarget}${about(premiums.premiumTarget)}`
            : `TP1 ${trade.spotTarget1}${about(premiums.premiumTarget1)}, TP2 ${trade.spotTarget}${about(premiums.premiumTarget)}`);
      if (trade.entryAt && trade.entryAt > since) {
        this.send(trade, `${id}:entry`, trade.entryAt, 'info', `Bought ${trade.optionSymbol}`,
          `${label}: ${trade.quantity} at ₹${trade.entryPrice}. ${levels}.`);
      }
      if (trade.target1At && trade.target1At > since) {
        this.send(trade, `${id}:target1`, trade.target1At, 'success', `TP1 hit: ${trade.optionSymbol}`,
          `${label}: ${trade.target1Quantity ? `sold ${trade.target1Quantity} at ₹${trade.target1Price}` : 'nothing sold, 1 lot cannot be halved'}. The stop loss is now at the entry, ${trade.spotEntry}.`);
      }
      for (const [i, sale] of (trade.partSales ?? []).entries()) {
        const at = new Date(sale.at);
        if (at > since) {
          this.send(trade, `${id}:part:${i}:${sale.part}`, at, sale.price >= (trade.entryPrice ?? 0) ? 'success' : 'warn',
            `Sold a part: ${trade.optionSymbol}`,
            `${label}: ${sale.quantity} at ₹${sale.price}. The index closed beyond the ${PART_LABEL[sale.part] ?? sale.part}.`);
        }
      }
      if (trade.exitAt && trade.exitAt > since) {
        const result = trade.pnl === undefined ? 'The result is unknown.' : `Result ${rupees(trade.pnl)} before charges.`;
        this.send(trade, `${id}:exit`, trade.exitAt, (trade.pnl ?? 0) >= 0 ? 'success' : 'warn',
          `${EXIT_TITLE[trade.exitReason ?? ''] ?? 'Closed'}: ${trade.optionSymbol}`, `${label}. ${result}`);
      }
    }
  }

  private send(trade: Trade, event: string, at: Date, kind: NotificationKind, title: string, body: string) {
    if (this.sent.has(event)) return;
    this.sent.set(event, at.getTime());
    this.push.notifyOwner(trade.ownerId, {
      kind, title, body, source: 'auto-trade', href: '/india-auto-trade', dedupKey: `india-trade:${event}`,
    });
  }
}
