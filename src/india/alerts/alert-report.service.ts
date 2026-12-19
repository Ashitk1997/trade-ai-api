import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock } from '../market/session';
import { escapeHtml } from './alert-messages';
import { buildReport, DailyReport, dayTitle, reportPng } from './alert-report';
import { AlertSender } from './alert-sender.service';
import { AlertChannel, AlertSignal } from './alert.schemas';

/** 3:16 PM IST: after the 3:15 square-off. */
export const REPORT_AFTER = (15 * 60 + 16) * 60;
const CHECK_EVERY_S = 30;

/**
 * The daily P&L report of a user's India alerts: a PNG sent to their default Telegram group after 3:16 PM, once
 * every trade of the day is closed, and the same picture for download. Days without an entered or cancelled alert
 * (holidays, weekends) send nothing.
 */
@Injectable()
export class AlertReportService {
  private readonly logger = new Logger(AlertReportService.name);
  private nextCheck = 0;
  private running = false;

  constructor(
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    @InjectModel(AlertSignal.name, INDIA_CONNECTION) private readonly signals: Model<AlertSignal>,
    private readonly sender: AlertSender,
  ) {}

  async report(ownerId: string, day: string): Promise<DailyReport> {
    const rows = await this.signals.find({ ownerId, tradingDay: day }).lean<AlertSignal[]>().exec();
    return buildReport(day, rows);
  }

  async png(ownerId: string, day: string): Promise<{ report: DailyReport; png: Buffer }> {
    const report = await this.report(ownerId, day);
    return { report, png: await reportPng(report) };
  }

  /** Called every second by the worker; looks every 30 s after 3:16 PM. `now` is epoch seconds. */
  async tick(now = Date.now() / 1000): Promise<void> {
    const clock = istClock(now);
    if (this.running || now < this.nextCheck || clock.seconds < REPORT_AFTER || clock.weekday === 0 || clock.weekday === 6) return;
    if (!this.sender.configured()) return;
    this.running = true;
    this.nextCheck = now + CHECK_EVERY_S;
    try {
      await this.sendDue(clock.day);
    } finally {
      this.running = false;
    }
  }

  private async sendDue(day: string): Promise<void> {
    const owners = await this.signals.distinct('ownerId', { tradingDay: day }).exec();
    for (const ownerId of owners as string[]) {
      const channel = await this.channels.findOne({ ownerId, telegramChatId: { $ne: '' }, reportDay: { $ne: day } }).lean().exec();
      if (!channel) continue;
      // Only when every trade of the day is closed.
      const busy = await this.signals.exists({ ownerId, tradingDay: day, status: { $in: ['WAITING', 'OPEN'] } }).exec();
      if (busy) continue;
      // Claim the day first, so two workers or a slow send cannot send it twice.
      const claimed = await this.channels.updateOne({ _id: channel._id, reportDay: { $ne: day } }, { $set: { reportDay: day } }).exec();
      if (!claimed.modifiedCount) continue;
      try {
        const { report, png } = await this.png(ownerId, day);
        const caption = reportCaption(report);
        const sent = await this.sender.sendPhoto(channel.telegramChatId, png, caption, `india-alerts-${day}.png`);
        await this.channels.updateOne({ _id: channel._id }, {
          $set: { reportError: sent ? '' : 'The daily report could not be sent. Check the group and that the bot is in it.' },
        }).exec();
      } catch (error) {
        this.logger.warn(`India daily report for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
        await this.channels.updateOne({ _id: channel._id }, { $set: { reportError: 'The daily report could not be made.' } }).exec();
      }
    }
  }
}

/** Short HTML caption under the picture. */
export function reportCaption(report: DailyReport): string {
  const sign = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '');
  const rupees = `${sign(report.rupees)}₹${Math.abs(Math.round(report.rupees)).toLocaleString('en-IN')}`;
  return [
    `📊 <b>India Index Options · Daily Report</b>`,
    escapeHtml(dayTitle(report.day)),
    '',
    `${report.rupees >= 0 ? '✅' : '❌'} <b>${rupees}</b>  ·  ${sign(report.points)}${Math.abs(Math.round(report.points))} points  ·  ${report.trades} trade${report.trades === 1 ? '' : 's'}`,
    '',
    '<i>Not SEBI registered. Educational only — not investment advice.</i>',
  ].join('\n');
}
