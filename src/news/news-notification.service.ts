import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { StrategyAccessService } from '../access/strategy-access.service';
import { NewsConfigService } from './news-config.service';
import type { GoldDirection } from './news-impact.types';
import { NewsNotificationDedup } from './schemas/news-notification-dedup.schema';
import { EconomicNews } from './schemas/economic-news.schema';
import { NewsRiskSettings } from './schemas/news-risk-settings.schema';
import { TelegramAlertService } from '../auto-trade/telegram-alert.service';
import { NewsImpactService } from './news-impact.service';
import { formatApproachingTelegramMessage, goldOutlookHeadline } from './news-pre-release-outlook.util';
import type { AggregatedImpact } from './news-impact-scoring.util';
import { PushNotificationService } from '../notifications/push-notification.service';
import type { NotificationKind } from '../notifications/notification.types';
import { newsPushVoiceFor, newsTextForPush } from './news-push-voice.util';

export type NewsNotificationType =
  | 'HIGH_IMPACT_APPROACHING'
  | 'NEWS_RELEASED'
  | 'ACTUAL_AVAILABLE'
  | 'GOLD_BULLISH'
  | 'GOLD_BEARISH'
  | 'GOLD_MIXED'
  | 'TRADING_BLOCKED'
  | 'TRADING_ALLOWED';

@Injectable()
export class NewsNotificationService {
  private readonly logger = new Logger(NewsNotificationService.name);

  constructor(
    @InjectModel(NewsNotificationDedup.name) private readonly dedup: Model<NewsNotificationDedup>,
    @InjectModel(NewsRiskSettings.name) private readonly riskSettings: Model<NewsRiskSettings>,
    private readonly config: ConfigService,
    private readonly newsConfig: NewsConfigService,
    @Inject(forwardRef(() => TelegramAlertService))
    private readonly telegram: TelegramAlertService,
    private readonly impacts: NewsImpactService,
    private readonly push: PushNotificationService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  enabled(): boolean {
    const flag = this.config.get<string>('NEWS_TELEGRAM_ALERTS');
    if (flag === 'false' || flag === '0') return false;
    return this.telegram.isConfigured();
  }

  /** Economic news delivery: per-owner group in news settings, else TELEGRAM_CHAT_ID. */
  private async deliveryChatIds(ownerId?: string): Promise<string[]> {
    if (ownerId) {
      if (this.rules && !(await this.rules.telegram(ownerId))) return [];
      const risk = await this.riskSettings
        .findOne({ ownerId: new Types.ObjectId(ownerId) })
        .select({ telegramChatId: 1 })
        .lean()
        .exec();
      const chosen = this.telegram.resolveChatId(risk?.telegramChatId?.trim());
      if (chosen) return [chosen];
    }
    const def = this.telegram.resolveChatId();
    return def ? [def] : [];
  }

  async notifyOnce(type: NewsNotificationType, eventId: string, text: string) {
    let sent = false;
    if (this.enabled()) {
      const chats = await this.deliveryChatIds();
      if (!chats.length) {
        this.logger.warn('News Telegram skipped: no delivery chat id (set TELEGRAM_CHAT_ID in .env).');
      } else {
        for (const chatId of chats) {
          const dedupKey = `${type}:${eventId}:${chatId}`;
          try {
            await this.dedup.create({ dedupKey, eventId, notificationType: type });
          } catch {
            continue;
          }
          const ok = await this.telegram.sendPlainMessage(chatId, text, 'HTML');
          if (ok) {
            sent = true;
            this.logger.log(`News Telegram sent (${type}) · …${chatId.slice(-6)}`);
          } else {
            await this.dedup.deleteOne({ dedupKey }).exec();
            this.logger.warn(`News Telegram send failed (${type}) · …${chatId.slice(-6)}`);
          }
        }
      }
    }
    void this.deliverNewsPushBroadcast(type, eventId, text);
    return sent;
  }

  private newsKind(type: NewsNotificationType): NotificationKind {
    if (type === 'TRADING_BLOCKED') return 'error';
    if (type === 'TRADING_ALLOWED' || type === 'GOLD_BULLISH' || type === 'GOLD_BEARISH') return 'success';
    if (type.startsWith('GOLD_') || type === 'HIGH_IMPACT_APPROACHING') return 'warn';
    return 'info';
  }

  private newsTitleBody(type: NewsNotificationType, htmlText: string): { title: string; body: string } {
    const plain = newsTextForPush(htmlText);
  const parts = plain.split(' · ').filter(Boolean);
  const title =
      parts[0]?.slice(0, 120) ||
      (type === 'HIGH_IMPACT_APPROACHING'
        ? 'High-impact news'
        : type === 'TRADING_BLOCKED'
          ? 'Trading blocked'
          : 'Economic news');
  const body = (parts.slice(1).join(' · ') || plain).slice(0, 240);
    return { title, body };
  }

  private async ownerWantsNewsPush(ownerId: string): Promise<boolean> {
    const risk = await this.riskSettings.findOne({ ownerId: new Types.ObjectId(ownerId) }).lean().exec();
    return risk?.newsTelegramAlerts !== false;
  }

  private deliverNewsPushToOwner(
    ownerId: string,
    type: NewsNotificationType,
    dedupSuffix: string,
    htmlText: string,
  ): void {
    void (async () => {
      if (!(await this.ownerWantsNewsPush(ownerId))) return;
      const { title, body } = this.newsTitleBody(type, htmlText);
      const voiceSpeech = newsPushVoiceFor(type, title, body);
      this.push.notifyOwner(ownerId, {
        title,
        body,
        kind: this.newsKind(type),
        source: 'news',
        href: '/news',
        dedupKey: `news:${type}:${dedupSuffix}`,
        voiceSpeech,
      });
    })();
  }

  private deliverNewsPushBroadcast(type: NewsNotificationType, eventId: string, htmlText: string): void {
    void (async () => {
      const owners = await this.push.ownerIdsWithPushDevices();
      for (const ownerId of owners) {
        this.deliverNewsPushToOwner(ownerId, type, eventId, htmlText);
      }
    })();
  }

  async notifyApproaching(
    event: Pick<EconomicNews, 'eventId' | 'event' | 'importance' | 'dateUtc' | 'forecast' | 'previous'>,
  ) {
    if (event.importance !== 'HIGH' && event.importance !== 'MEDIUM') return;
    const leadMin = newsApproachLeadMinutes(this.config);
    const tz = this.newsConfig.timezone();
    const local = new Intl.DateTimeFormat('en-IN', {
      timeZone: tz,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(event.dateUtc);
    let text: string;
    try {
      const outlook = await this.impacts.buildPreReleaseOutlook(event as EconomicNews);
      text = formatApproachingTelegramMessage({
        event,
        localWhen: local,
        timezone: tz,
        leadMin,
        outlook,
      });
    } catch (error) {
      this.logger.warn(
        `Pre-release outlook failed for ${event.eventId}: ${error instanceof Error ? error.message : error}`,
      );
      text = `📅 High-impact news in ~${leadMin} min\n<b>${escapeHtml(event.event)}</b>\n${local} (${tz})\nImpact: ${event.importance}`;
    }
    await this.notifyOnce('HIGH_IMPACT_APPROACHING', event.eventId, text);
  }

  async notifyReleased(event: Pick<EconomicNews, 'eventId' | 'event' | 'actual' | 'forecast'>) {
    const text = `📢 News released\n<b>${escapeHtml(event.event)}</b>\nActual: ${event.actual ?? '—'}\nForecast: ${event.forecast ?? '—'}`;
    await this.notifyOnce('NEWS_RELEASED', event.eventId, text);
    if (event.actual) {
      await this.notifyOnce('ACTUAL_AVAILABLE', event.eventId, text);
    }
  }

  async notifyImpact(
    eventId: string,
    eventName: string,
    direction: GoldDirection,
    score: number,
    detail?: Pick<AggregatedImpact, 'fundamentalAnalysis' | 'marketConfirmation'> & { impactStrength?: string },
  ) {
    const type: NewsNotificationType =
      direction === 'GOLD_BULLISH'
        ? 'GOLD_BULLISH'
        : direction === 'GOLD_BEARISH'
          ? 'GOLD_BEARISH'
          : direction === 'GOLD_MIXED'
            ? 'GOLD_MIXED'
            : 'GOLD_MIXED';
    if (direction === 'GOLD_NEUTRAL') return;
    const headline = goldOutlookHeadline(direction);
    const strength = detail?.impactStrength ? ` · ${detail.impactStrength}` : '';
    const fund = detail?.fundamentalAnalysis
      ? `\n<i>${escapeHtml(detail.fundamentalAnalysis)}</i>`
      : '';
    const mkt =
      detail?.marketConfirmation && detail.marketConfirmation !== 'Macro confirmation pending.'
        ? `\n📊 ${escapeHtml(detail.marketConfirmation)}`
        : '';
    const text =
      `📢 Post-release read\n${headline}\n<b>${escapeHtml(eventName)}</b>\nScore: ${score}/100${strength}${fund}${mkt}`;
    await this.notifyOnce(type, eventId, text);
  }

  async notifyTradingBlocked(eventId: string, reason: string, ownerId?: string) {
    const text = `🛑 Auto gold trading blocked\n${escapeHtml(reason)}`;
    const bucket = `risk:${eventId}:${Math.floor(Date.now() / 600_000)}`;
    if (ownerId) {
      const ok = await this.notifyOwner(ownerId, 'TRADING_BLOCKED', bucket, text);
      // Without Telegram settings it stays with the account's own push; the server's group is not told either.
      if (!ok && ((await this.rules?.telegram(ownerId)) ?? true)) await this.notifyOnce('TRADING_BLOCKED', bucket, text);
      return;
    }
    await this.notifyOnce('TRADING_BLOCKED', bucket, text);
  }

  async notifyOwner(ownerId: string, type: NewsNotificationType, dedupSuffix: string, text: string) {
    const risk = await this.riskSettings.findOne({ ownerId: new Types.ObjectId(ownerId) }).lean().exec();
    if (risk?.newsTelegramAlerts === false) return false;
    this.deliverNewsPushToOwner(ownerId, type, dedupSuffix, text);
    if (!this.enabled()) return false;
    const chats = await this.deliveryChatIds(ownerId);
    if (!chats.length) return false;
    let sent = false;
    for (const chatId of chats) {
      const dedupKey = `${type}:${dedupSuffix}:${chatId}`;
      try {
        await this.dedup.create({ dedupKey, notificationType: type });
      } catch {
        continue;
      }
      const ok = await this.telegram.sendPlainMessage(chatId, text, 'HTML');
      if (ok) {
        sent = true;
        this.logger.log(`News Telegram sent (${type}) · owner · …${chatId.slice(-6)}`);
      } else {
        await this.dedup.deleteOne({ dedupKey }).exec();
      }
    }
    return sent;
  }

  async sendTest(ownerId: string): Promise<{ ok: boolean; message?: string; deliveryChatId?: string }> {
    await this.rules?.assertTelegram(ownerId);
    if (!this.enabled()) {
      return { ok: false, message: 'News Telegram off — set TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, NEWS_TELEGRAM_ALERTS=true.' };
    }
    const risk = await this.riskSettings.findOne({ ownerId: new Types.ObjectId(ownerId) }).lean().exec();
    if (risk?.newsTelegramAlerts === false) {
      return { ok: false, message: 'News Telegram disabled in Economic news → Telegram news alerts.' };
    }
    const chats = await this.deliveryChatIds(ownerId);
    const eventId = `manual-test:${ownerId}:${Date.now()}`;
    const text =
      '📰 <b>TradeAI Pro — news alerts test</b>\n'
      + 'Calendar (~10 min before) includes sentiment + surprise map; release adds post-read score.';
    const ok = await this.notifyOwner(ownerId, 'NEWS_RELEASED', eventId, text);
    return {
      ok,
      deliveryChatId: chats[0] || undefined,
      message: ok ? undefined : 'Bot could not post — pick a Telegram group and add the bot as admin.',
    };
  }
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function newsApproachLeadMinutes(config: ConfigService): number {
  const n = Number(config.get<string>('NEWS_ALERT_APPROACH_MINUTES'));
  return Number.isInteger(n) && n > 0 ? n : 10;
}