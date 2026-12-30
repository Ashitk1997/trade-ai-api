import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StrategyAccessService } from '../access/strategy-access.service';
import { AlertSender } from '../india/alerts/alert-sender.service';
import { buildForexReport, forexReportPng, ForexDailyReport } from './forex-alert-report';
import { ForexAlertChannel, ForexAlertSignal } from './forex-alert.schemas';

/** 11:30 PM IST, Monday to Friday. */
const REPORT_AT_MIN = 23 * 60 + 30;
const CHECK_MS = 60_000;

const ist = (now: number) => {
  const date = new Date(now * 1000 + 5.5 * 3_600_000);
  return { day: date.toISOString().slice(0, 10), weekday: date.getUTCDay(), minute: date.getUTCHours() * 60 + date.getUTCMinutes() };
};

/** The IST day as UTC bounds. */
const dayBounds = (day: string) => {
  const start = new Date(Date.parse(`${day}T00:00:00+05:30`));
  return { $gte: start, $lt: new Date(start.getTime() + 86_400_000) };
};

/** The forex daily P&L picture (pips): to the user's default group at 11:30 PM IST on weekdays, and for any day on the page. */
@Injectable()
export class ForexAlertReportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ForexAlertReportService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @InjectModel(ForexAlertChannel.name) private readonly channels: Model<ForexAlertChannel>,
    @InjectModel(ForexAlertSignal.name) private readonly signals: Model<ForexAlertSignal>,
    private readonly sender: AlertSender,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.FOREX_ALERTS_DISABLED === 'true') return;
    this.timer = setInterval(() => void this.tick().catch((error) => this.logger.warn(`Forex reports: ${String(error)}`)), CHECK_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async report(ownerId: string, day: string): Promise<ForexDailyReport> {
    const bounds = dayBounds(day);
    const rows = await this.signals.find({
      ownerId, $or: [{ entryAt: bounds }, { status: 'CANCELLED', tradingDay: day }],
    }).lean<ForexAlertSignal[]>().exec();
    return buildForexReport(day, rows);
  }

  async png(ownerId: string, day: string) {
    const report = await this.report(ownerId, day);
    return { report, png: await forexReportPng(report) };
  }

  /** `now` is epoch seconds. Each user's report goes once, claimed before it is sent. */
  async tick(now = Date.now() / 1000): Promise<void> {
    const clock = ist(now);
    if (this.running || clock.weekday === 0 || clock.weekday === 6 || clock.minute < REPORT_AT_MIN || !this.sender.configured()) return;
    this.running = true;
    try {
      const owners = await this.signals.distinct('ownerId', { entryAt: dayBounds(clock.day) }).exec();
      for (const ownerId of owners as string[]) {
        if (this.rules && !(await this.rules.telegram(ownerId))) continue;
        const channel = await this.channels.findOneAndUpdate(
          { ownerId, telegramChatId: { $ne: '' }, reportDay: { $ne: clock.day } },
          { $set: { reportDay: clock.day } },
          { returnDocument: 'after' },
        ).lean().exec();
        if (!channel) continue;
        const { report, png } = await this.png(ownerId, clock.day);
        const caption = `📊 <b>Forex daily report</b> · ${report.trades} trade${report.trades === 1 ? '' : 's'} · `
          + `<b>${report.pips > 0 ? '+' : ''}${report.pips} pips</b>`;
        const ok = await this.sender.sendPhoto(channel.telegramChatId, png, caption, `forex-alerts-${clock.day}.png`);
        await this.channels.updateOne({ ownerId }, { $set: { reportError: ok ? '' : 'The daily report could not be sent to Telegram.' } }).exec();
      }
    } finally {
      this.running = false;
    }
  }
}
