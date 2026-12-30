import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { telegramChatIdsMatch } from '../../telegram-group-signals/telegram-chat-id.util';
import { istClock, SESSION_CLOSE } from '../market/session';
import { escapeHtml } from './alert-messages';
import { buildReport, DailyReport, dayTitle, reportPng } from './alert-report';
import { AlertSender } from './alert-sender.service';
import { AlertChannel, AlertSetting, AlertSignal } from './alert.schemas';

/** 3:16 PM IST: after the 3:15 square-off. */
export const REPORT_AFTER = (15 * 60 + 16) * 60;
/**
 * 3:31 PM: the alert engine stops at the 3:30 close, so a signal still waiting or open then is stuck (no price at the
 * square-off). The report goes anyway, that row shown as Open, instead of never.
 */
export const REPORT_LATEST = SESSION_CLOSE + 60;
/** Until 4:30 PM a report Telegram refused everywhere is tried again (every 30 s). */
const RETRY_UNTIL = (16 * 60 + 30) * 60;
const CHECK_EVERY_S = 30;

/**
 * The daily P&L report of a user's India alerts: a PNG sent after 3:16 PM, once every trade of the day is closed (at
 * the latest 3:31 PM), and the same picture for download and for the /report command. It goes to each group the
 * day's alerts went to, with that group's alerts only; without one, to the default group. The free group, when set,
 * gets the whole day's report. Days without an entered or cancelled alert (holidays, weekends) send nothing.
 */
@Injectable()
export class AlertReportService {
  private readonly logger = new Logger(AlertReportService.name);
  private nextCheck = 0;
  private running = false;

  constructor(
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    @InjectModel(AlertSignal.name, INDIA_CONNECTION) private readonly signals: Model<AlertSignal>,
    @InjectModel(AlertSetting.name, INDIA_CONNECTION) private readonly settings: Model<AlertSetting>,
    private readonly sender: AlertSender,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  /** `chatId`: only the alerts sent to that group. */
  async report(ownerId: string, day: string, chatId?: string): Promise<DailyReport> {
    const rows = await this.signals.find({ ownerId, tradingDay: day }).lean<AlertSignal[]>().exec();
    return buildReport(day, chatId === undefined ? rows : rows.filter((row) => telegramChatIdsMatch(row.paidChatId ?? '', chatId)));
  }

  async png(ownerId: string, day: string, chatId?: string): Promise<{ report: DailyReport; png: Buffer }> {
    const report = await this.report(ownerId, day, chatId);
    return { report, png: await reportPng(report) };
  }

  /**
   * /report in a Telegram group: whose India alerts go there (default group, a strategy row's group or a group a
   * signal was sent to), or null when none.
   */
  async ownerOfChat(chatId: string): Promise<{ ownerId: string; isDefault: boolean } | null> {
    const channels = await this.channels.find(
      { $or: [{ telegramChatId: { $ne: '' } }, { freeChatId: { $ne: '' } }] }, { ownerId: 1, telegramChatId: 1, freeChatId: 1 },
    ).lean().exec();
    // The free group gets the whole day, like the default group.
    const byDefault = channels.find((row) => telegramChatIdsMatch(row.telegramChatId, chatId) || telegramChatIdsMatch(row.freeChatId ?? '', chatId));
    if (byDefault) return { ownerId: byDefault.ownerId, isDefault: true };
    const settings = await this.settings.find({ telegramChatId: { $ne: '' } }, { ownerId: 1, telegramChatId: 1 }).lean().exec();
    const bySetting = settings.find((row) => telegramChatIdsMatch(row.telegramChatId, chatId));
    if (bySetting) return { ownerId: bySetting.ownerId, isDefault: false };
    const chats = await this.signals.distinct('paidChatId', { paidChatId: { $nin: [null, ''] } }).exec() as string[];
    const sent = chats.find((chat) => telegramChatIdsMatch(chat, chatId));
    const signal = sent ? await this.signals.findOne({ paidChatId: sent }, { ownerId: 1 }).lean().exec() : null;
    return signal ? { ownerId: signal.ownerId, isDefault: false } : null;
  }

  /**
   * The report for the /report command, sent to `chatId`. The default group gets every alert of the owner when no
   * alert of the day carries a group; any other group only its own alerts.
   */
  async sendToChat(chatId: string, day: string): Promise<'SENT' | 'NOT_LINKED' | 'EMPTY' | 'FAILED'> {
    const owner = await this.ownerOfChat(chatId);
    if (!owner || (this.rules && !(await this.rules.telegram(owner.ownerId)))) return 'NOT_LINKED';
    const own = await this.report(owner.ownerId, day, chatId);
    const report = own.trades || own.cancelled || !owner.isDefault ? own : await this.report(owner.ownerId, day);
    if (!report.trades && !report.cancelled) return 'EMPTY';
    const sent = await this.sender.sendPhoto(chatId, await reportPng(report), reportCaption(report), `india-alerts-${day}.png`);
    return sent ? 'SENT' : 'FAILED';
  }

  /** Called every second by the worker; looks every 30 s after 3:16 PM. `now` is epoch seconds. */
  async tick(now = Date.now() / 1000): Promise<void> {
    const clock = istClock(now);
    if (this.running || now < this.nextCheck || clock.seconds < REPORT_AFTER || clock.weekday === 0 || clock.weekday === 6) return;
    if (!this.sender.configured()) return;
    this.running = true;
    this.nextCheck = now + CHECK_EVERY_S;
    try {
      await this.sendDue(clock.day, clock.seconds);
    } finally {
      this.running = false;
    }
  }

  private async sendDue(day: string, seconds: number): Promise<void> {
    const owners = await this.signals.distinct('ownerId', { tradingDay: day }).exec();
    for (const ownerId of owners as string[]) {
      try {
        await this.sendOwner(ownerId, day, seconds);
      } catch (error) {
        this.logger.warn(`India daily report for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private async sendOwner(ownerId: string, day: string, seconds: number): Promise<void> {
    if (this.rules && !(await this.rules.telegram(ownerId))) return;
    const channel = await this.channels.findOne({ ownerId }).lean().exec();
    if (channel?.reportDay === day) return;
    // Every trade of the day closed, or the session is over (a stuck one shows as Open).
    const busy = await this.signals.exists({ ownerId, tradingDay: day, status: { $in: ['WAITING', 'OPEN'] } }).exec();
    if (busy && seconds < REPORT_LATEST) return;

    const groups = (await this.signals.distinct('paidChatId', { ownerId, tradingDay: day, paidChatId: { $nin: [null, ''] } }).exec() as string[])
      .filter((chat, i, all) => all.findIndex((other) => telegramChatIdsMatch(other, chat)) === i);
    const targets: Array<{ chatId: string; own: boolean }> = groups.length
      ? groups.map((chatId) => ({ chatId, own: true }))
      : channel?.telegramChatId ? [{ chatId: channel.telegramChatId, own: false }] : [];
    // The free group: the whole day's report, once, unless it is already one of the groups.
    const free = channel?.freeChatId ?? '';
    if (free && !targets.some((target) => telegramChatIdsMatch(target.chatId, free))) targets.push({ chatId: free, own: false });
    if (!targets.length) {
      if (channel && !channel.reportError) {
        await this.channels.updateOne({ _id: channel._id }, { $set: { reportError: 'No Telegram group for the daily report. Set a default group.' } }).exec();
      }
      return;
    }

    // Claim the day first, so two workers or a slow send cannot send it twice.
    const claimed = await this.channels.updateOne(
      { ownerId, reportDay: { $ne: day } }, { $set: { reportDay: day } }, { upsert: true },
    ).exec().catch(() => ({ modifiedCount: 0, upsertedCount: 0 }));
    if (!claimed.modifiedCount && !claimed.upsertedCount) return;

    let sent = 0;
    for (const target of targets) {
      const { report, png } = await this.png(ownerId, day, target.own ? target.chatId : undefined);
      if (!report.trades && !report.cancelled) continue;
      if (await this.sender.sendPhoto(target.chatId, png, reportCaption(report), `india-alerts-${day}.png`)) sent += 1;
      else this.logger.warn(`India daily report for ${ownerId} was not taken by Telegram group ${target.chatId}.`);
    }
    const failed = sent === 0;
    const retry = failed && seconds < RETRY_UNTIL;
    await this.channels.updateOne({ ownerId }, {
      $set: {
        reportError: failed ? 'The daily report could not be sent. Check the group and that the bot is in it.' : '',
        // Nothing went out: free the day so the next check tries again.
        ...(retry ? { reportDay: '' } : {}),
      },
    }).exec();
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
    `${report.rupees >= 0 ? '✅' : '❌'} <b>${rupees}</b>  ·  ${sign(report.points)}${Math.abs(Math.round(report.points))} points  ·  ${report.trades} trade${report.trades === 1 ? '' : 's'}  ·  1 lot each`,
    '',
    '<i>Not SEBI registered. Educational only — not investment advice.</i>',
  ].join('\n');
}
