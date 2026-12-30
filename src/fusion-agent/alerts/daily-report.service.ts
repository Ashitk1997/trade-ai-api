import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { dayTitle } from '../../india/alerts/alert-report';
import { telegramChatIdsMatch } from '../../telegram-group-signals/telegram-chat-id.util';
import { SettingsService } from '../settings/settings.service';
import { agentReportPng, buildAgentReport, dollars, REPORT_LOTS } from './daily-report-png';
import { AlertEvent } from './schemas/alert-event.schema';
import { DailyReportRun } from './schemas/daily-report-run.schema';
import { TelegramService } from './telegram.service';

const DAY_MS = 86_400_000;
/** 11:30 PM IST, as UTC time of day. Gold and crypto trade around the clock, so a report covers the 24 hours before it. */
const REPORT_AT_MS = 18 * 3_600_000;
/** A server that was off at 11:30 PM still sends the report when it starts within this time. */
const LATE_MS = 12 * 3_600_000;
const RETRY_MS = 10 * 60_000;
/** Before 30 Dec 2026 a shared group got the same alert from each account within one scan; the report lists it once. */
const SAME_ALERT_MS = 5 * 60_000;

/** The newest finished report day: 11:30 PM IST to 11:30 PM IST, named after the day it ends on. */
export function reportWindow(now: number): { start: Date; end: Date; day: string } {
  const end = Math.floor((now - REPORT_AT_MS) / DAY_MS) * DAY_MS + REPORT_AT_MS;
  return { start: new Date(end - DAY_MS), end: new Date(end), day: new Date(end).toISOString().slice(0, 10) };
}

/** `alerts` by time. The same signal, sent again to the group for another account, is left out. */
export function withoutRepeats<T extends Pick<AlertEvent, 'ownerId' | 'symbol' | 'timeframe' | 'decision' | 'telegramSentAt'>>(alerts: T[]): T[] {
  const last = new Map<string, T>();
  return alerts.filter((alert) => {
    const key = `${alert.symbol}|${alert.timeframe}|${alert.decision}`;
    const before = last.get(key);
    if (before && before.ownerId !== alert.ownerId
      && alert.telegramSentAt!.getTime() - before.telegramSentAt!.getTime() < SAME_ALERT_MS) return false;
    last.set(key, alert);
    return true;
  });
}

/** The Fusion AI Agent's day as a picture, once to every Telegram group that got its alerts. */
@Injectable()
export class DailyReportService {
  private readonly logger = new Logger(DailyReportService.name);
  private running = false;
  private retryAt = 0;

  constructor(
    @InjectModel(AlertEvent.name) private readonly alertModel: Model<AlertEvent>,
    @InjectModel(DailyReportRun.name) private readonly runModel: Model<DailyReportRun>,
    private readonly telegram: TelegramService,
    private readonly settings: SettingsService,
  ) {}

  /** Called every minute. */
  async tick(now = Date.now()): Promise<void> {
    if (this.running || now < this.retryAt || !this.telegram.configured) return;
    const { start, end, day } = reportWindow(now);
    if (now - end.getTime() > LATE_MS) return;
    this.running = true;
    try {
      for (const [chatId, alerts] of await this.byChat(start, end)) {
        if (!(await this.send(chatId, day, alerts))) this.retryAt = now + RETRY_MS;
      }
    } finally {
      this.running = false;
    }
  }

  /** The /ai_report command: the alerts this group got on `day` (11:30 PM to 11:30 PM IST), as far as it has gone. */
  async sendToChat(chatId: string, day: string): Promise<'SENT' | 'NOT_LINKED' | 'EMPTY' | 'FAILED'> {
    const end = Date.parse(`${day}T00:00:00Z`) + REPORT_AT_MS;
    const chats = await this.byChat(new Date(end - DAY_MS), new Date(end));
    const found = [...chats].find(([chat]) => telegramChatIdsMatch(chat, chatId));
    if (!found) {
      // A group that gets no Agent alerts is not told about this report.
      const owners: string[] = await this.alertModel.distinct('ownerId', { telegramSentAt: { $ne: null } });
      const groups = await this.chatOf(owners);
      return [...groups.values()].some((chat) => chat && telegramChatIdsMatch(chat, chatId)) ? 'EMPTY' : 'NOT_LINKED';
    }
    return (await this.photo(found[0], day, found[1])) === null ? 'FAILED' : 'SENT';
  }

  /** The picture with its caption; null when it could not be made or Telegram did not take it. */
  private async photo(chatId: string, day: string, alerts: AlertEvent[]): Promise<number | null> {
    try {
      const report = buildAgentReport(day, alerts);
      const caption = `📊 Fusion AI Agent · Daily report · ${dayTitle(day)}\n`
        + `${report.trades} ${report.trades === 1 ? 'alert' : 'alerts'} · ${report.wins} won · ${dollars(report.usd)} (${REPORT_LOTS} lot)`;
      return await this.telegram.sendPhotoPng(await agentReportPng(report), caption, chatId);
    } catch (error) {
      this.logger.warn(`Fusion Agent daily report: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /** The group of each account; '' while its Telegram alerts are off. */
  private async chatOf(ownerIds: string[]): Promise<Map<string, string>> {
    const chats = new Map<string, string>();
    for (const ownerId of new Set(ownerIds)) {
      const { telegramEnabled, telegramChatId } = await this.settings.getOrCreate(ownerId);
      chats.set(ownerId, telegramEnabled === false || !(await this.settings.telegramOpen(ownerId)) ? '' : this.telegram.resolveChatId(telegramChatId));
    }
    return chats;
  }

  private async byChat(start: Date, end: Date): Promise<Map<string, AlertEvent[]>> {
    const alerts = await this.alertModel
      .find({ telegramSentAt: { $gte: start, $lt: end }, telegramRepeat: { $ne: true }, decision: { $in: ['BUY', 'SELL'] } })
      .sort({ telegramSentAt: 1 })
      .lean<AlertEvent[]>();
    const chatOf = await this.chatOf(alerts.map((alert) => alert.ownerId));
    const chats = new Map<string, AlertEvent[]>();
    for (const alert of alerts) {
      const chatId = chatOf.get(alert.ownerId);
      if (chatId) chats.set(chatId, [...(chats.get(chatId) ?? []), alert]);
    }
    return new Map([...chats].map(([chatId, list]) => [chatId, withoutRepeats(list)]));
  }

  /** False when Telegram did not take it. The day is claimed first, so two processes cannot send it twice. */
  private async send(chatId: string, day: string, alerts: AlertEvent[]): Promise<boolean> {
    const run = { istDate: `${day} ${chatId}` };
    const claimed = await this.runModel.updateOne(run, { $setOnInsert: { alertCount: alerts.length } }, { upsert: true })
      .catch((error: { code?: number }) => {
        if (error?.code === 11000) return { upsertedCount: 0 };
        throw error;
      });
    if (!claimed.upsertedCount) return true;
    const messageId = await this.photo(chatId, day, alerts);
    if (messageId === null) {
      await this.runModel.deleteOne(run);
      return false;
    }
    await this.runModel.updateOne(run, { $set: { telegramMessageId: messageId } });
    this.logger.log(`Fusion Agent daily report of ${day} sent: ${alerts.length} alerts`);
    return true;
  }
}
