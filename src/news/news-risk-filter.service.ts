import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { StrategyAccessService } from '../access/strategy-access.service';
import { isAutomatedOrderComment, isGoldSymbol } from './news-order.util';
import { NewsConfigService } from './news-config.service';
import { NewsSyncService } from './news-sync.service';
import { NewsNotificationService } from './news-notification.service';
import { NewsVolatilityService } from './news-volatility.service';
import { NewsDynamicConfigService } from './news-dynamic-config.service';
import { EconomicNews } from './schemas/economic-news.schema';
import { NewsAuditLog } from './schemas/news-audit-log.schema';
import { NewsRiskSettings as NewsRiskSettingsModel } from './schemas/news-risk-settings.schema';

export type NewsRiskStatus = 'TRADING_ALLOWED' | 'NEWS_WARNING' | 'TRADING_BLOCKED';

export type NewsRiskDecision = {
  status: NewsRiskStatus;
  reason: string;
  blockingEventId?: string;
  blockingEvent?: string;
  windowEndsAt?: string;
  staleCalendar?: boolean;
};

@Injectable()
export class NewsRiskFilterService {
  constructor(
    @InjectModel(EconomicNews.name) private readonly events: Model<EconomicNews>,
    @InjectModel(NewsRiskSettingsModel.name) private readonly settings: Model<NewsRiskSettingsModel>,
    @InjectModel(NewsAuditLog.name) private readonly audit: Model<NewsAuditLog>,
    private readonly newsConfig: NewsConfigService,
    private readonly sync: NewsSyncService,
    private readonly notify: NewsNotificationService,
    private readonly volatility: NewsVolatilityService,
    private readonly dynamic: NewsDynamicConfigService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  async settingsForOwner(ownerId: string) {
    const oid = new Types.ObjectId(ownerId);
    let row = await this.settings.findOne({ ownerId: oid }).exec();
    if (!row) {
      const [windows, limits] = await Promise.all([
        this.dynamic.defaultRiskWindows(),
        this.dynamic.defaultUserLimits(),
      ]);
      row = await this.settings.create({
        ownerId: oid,
        filterEnabled: false,
        stalePolicy: this.newsConfig.defaultStalePolicy(),
        windows,
        maxSpreadPrice: limits.maxSpreadPrice,
        maxVolatilityRangeRatio: limits.maxVolatilityRangeRatio,
      });
    }
    return this.toPublicSettingsAsync(row);
  }

  async resetToPlatformDefaults(ownerId: string) {
    const [windows, limits] = await Promise.all([
      this.dynamic.defaultRiskWindows(),
      this.dynamic.defaultUserLimits(),
    ]);
    return this.updateSettings(ownerId, {
      windows,
      maxSpreadPrice: limits.maxSpreadPrice,
      maxVolatilityRangeRatio: limits.maxVolatilityRangeRatio,
    });
  }

  async updateSettings(ownerId: string, patch: Record<string, unknown>) {
    const oid = new Types.ObjectId(ownerId);
    const set: Record<string, unknown> = { ...patch };
    const unset: Record<string, 1> = {};
    if ('telegramChatId' in set) {
      const trimmed = String(set.telegramChatId ?? '').trim();
      if (trimmed) await this.rules?.assertChat(ownerId, trimmed, (await this.settings.findOne({ ownerId: oid }).lean().exec())?.telegramChatId);
      if (trimmed) set.telegramChatId = trimmed;
      else {
        delete set.telegramChatId;
        unset.telegramChatId = 1;
      }
    }
    const update: Record<string, unknown> = Object.keys(set).length ? { $set: set } : {};
    if (Object.keys(unset).length) update.$unset = unset;
    const row = await this.settings
      .findOneAndUpdate({ ownerId: oid }, update, { upsert: true, returnDocument: 'after' })
      .exec();
    return this.toPublicSettingsAsync(row!);
  }

  async evaluateForOwner(ownerId: string, now = new Date()): Promise<NewsRiskDecision> {
    if (!this.newsConfig.tradeFilterEnforced()) {
      return { status: 'TRADING_ALLOWED', reason: 'News trade filter is off (NEWS_TRADE_FILTER_ENABLED).' };
    }
    const settings = await this.settingsForOwnerRecord(ownerId);
    if (!settings.filterEnabled) {
      return { status: 'TRADING_ALLOWED', reason: 'News filter disabled.' };
    }
    if (settings.manualOverrideActive && settings.manualOverrideUntil && settings.manualOverrideUntil > now) {
      return { status: 'TRADING_ALLOWED', reason: 'Manual news override active.' };
    }

    let provider = await this.sync.providerStatus();
    if (!provider.configured) {
      return this.staleDecision(settings, 'Calendar provider is not configured (set NEWS_API_KEY).', true);
    }
    if (provider.staleByAge && provider.configured) {
      await this.sync.syncNow();
      provider = await this.sync.providerStatus();
    }
    if (provider.stale) {
      const syncHint = formatCalendarSyncHint(provider.lastError);
      return this.staleDecision(
        settings,
        syncHint || 'Economic calendar data is stale. Open Economic News to sync or adjust news filter settings.',
        true,
      );
    }
    if (provider.staleByAge && provider.eventsInDb > 0) {
      const syncHint = formatCalendarSyncHint(provider.lastError);
      const policy = settings.stalePolicy || this.newsConfig.defaultStalePolicy();
      const reason = syncHint
        ? `Calendar sync is delayed — using cached events. (${syncHint})`
        : 'Calendar sync is delayed — using cached events in the database.';
      if (policy === 'allow') return { status: 'TRADING_ALLOWED', reason, staleCalendar: true };
      if (policy === 'warn') return { status: 'NEWS_WARNING', reason, staleCalendar: true };
      /** default block policy: still allow when cached data exists (degraded mode). */
      return { status: 'NEWS_WARNING', reason, staleCalendar: true };
    }

    const match = await this.findActiveBlockEvent(now, settings);
    if (!match) {
      return { status: 'TRADING_ALLOWED', reason: 'No high-impact news window active.' };
    }
    return {
      status: 'TRADING_BLOCKED',
      reason: `High-impact news window: ${match.event} (${match.importance}).`,
      blockingEventId: match.eventId,
      blockingEvent: match.event,
      windowEndsAt: match.windowEndsAt.toISOString(),
    };
  }

  async assertOrderAllowed(input: {
    ownerId: string;
    accountId?: string;
    symbol: string;
    comment?: string;
    newsRiskOverride?: boolean;
  }): Promise<void> {
    if (!this.newsConfig.tradeFilterEnforced()) return;
    if (!isGoldSymbol(input.symbol)) return;

    const settings = await this.settingsForOwnerRecord(input.ownerId);
    const platformDefaults = await this.dynamic.defaultUserLimits();
    const automated = isAutomatedOrderComment(input.comment);
    const manual = !automated;
    if (manual && !settings.blockManualDuringNews) return;

    if ((automated || settings.blockManualDuringNews) && settings.spreadCheckEnabled) {
      const spread = await this.volatility.evaluateSpread({
        ownerId: input.ownerId,
        accountId: input.accountId,
        symbol: input.symbol,
        maxSpreadPrice: settings.maxSpreadPrice ?? platformDefaults.maxSpreadPrice,
      });
      if (!spread.allowed) {
        await this.audit.create({
          ownerId: new Types.ObjectId(input.ownerId),
          action: 'TRADING_BLOCKED',
          reason: spread.reason ?? 'Spread too wide.',
        });
        void this.notify.notifyTradingBlocked(
          `spread:${input.ownerId}`,
          spread.reason ?? 'Spread too wide.',
          input.ownerId,
        );
        throw new NewsBlockedException({
          status: 'TRADING_BLOCKED',
          reason: spread.reason ?? 'Spread too wide for news risk policy.',
        });
      }
    }

    if ((automated || settings.blockManualDuringNews) && settings.volatilityCheckEnabled) {
      const vol = await this.volatility.evaluateVolatility({
        maxRangeRatio: settings.maxVolatilityRangeRatio ?? platformDefaults.maxVolatilityRangeRatio,
      });
      if (!vol.allowed) {
        await this.audit.create({
          ownerId: new Types.ObjectId(input.ownerId),
          action: 'TRADING_BLOCKED',
          reason: vol.reason ?? 'Volatility too high.',
        });
        void this.notify.notifyTradingBlocked(
          `vol:${input.ownerId}`,
          vol.reason ?? 'Volatility too high.',
          input.ownerId,
        );
        throw new NewsBlockedException({
          status: 'TRADING_BLOCKED',
          reason: vol.reason ?? 'Volatility expansion blocks new entries.',
        });
      }
    }

    if (input.newsRiskOverride) {
      await this.audit.create({
        ownerId: new Types.ObjectId(input.ownerId),
        action: 'NEWS_OVERRIDE',
        reason: 'Order sent with newsRiskOverride.',
      });
      return;
    }

    const decision = await this.evaluateForOwner(input.ownerId);
    if (decision.status === 'TRADING_ALLOWED') return;

    if (decision.status === 'NEWS_WARNING') {
      await this.audit.create({
        ownerId: new Types.ObjectId(input.ownerId),
        action: 'NEWS_WARNING',
        reason: decision.reason,
        eventId: decision.blockingEventId,
      });
      return;
    }

    await this.audit.create({
      ownerId: new Types.ObjectId(input.ownerId),
      action: 'TRADING_BLOCKED',
      reason: decision.reason,
      eventId: decision.blockingEventId,
    });
    if (decision.blockingEventId) {
      void this.notify.notifyTradingBlocked(decision.blockingEventId, decision.reason, input.ownerId);
    }
    throw new NewsBlockedException(decision);
  }

  async riskStatus(ownerId: string) {
    const decision = await this.evaluateForOwner(ownerId);
    const next = await this.nextHighImpactEvent(new Date());
    return {
      ...decision,
      nextHighImpactEvent: next,
      filterEnabled: (await this.settingsForOwnerRecord(ownerId)).filterEnabled,
      tradeFilterEnforced: this.newsConfig.tradeFilterEnforced(),
    };
  }

  private async settingsForOwnerRecord(ownerId: string) {
    const oid = new Types.ObjectId(ownerId);
    let row = await this.settings.findOne({ ownerId: oid }).exec();
    if (!row) {
      const [windows, limits] = await Promise.all([
        this.dynamic.defaultRiskWindows(),
        this.dynamic.defaultUserLimits(),
      ]);
      row = await this.settings.create({
        ownerId: oid,
        filterEnabled: false,
        stalePolicy: this.newsConfig.defaultStalePolicy(),
        windows,
        maxSpreadPrice: limits.maxSpreadPrice,
        maxVolatilityRangeRatio: limits.maxVolatilityRangeRatio,
      });
    }
    return row;
  }

  private staleDecision(settings: NewsRiskSettingsModel, reason: string, stale: boolean): NewsRiskDecision {
    const policy = settings.stalePolicy || this.newsConfig.defaultStalePolicy();
    if (policy === 'allow') return { status: 'TRADING_ALLOWED', reason, staleCalendar: stale };
    if (policy === 'warn') return { status: 'NEWS_WARNING', reason, staleCalendar: stale };
    return { status: 'TRADING_BLOCKED', reason, staleCalendar: stale };
  }

  private async findActiveBlockEvent(now: Date, settings: NewsRiskSettingsModel) {
    const horizonStart = new Date(now.getTime() - 3 * 60 * 60_000);
    const horizonEnd = new Date(now.getTime() + 3 * 60 * 60_000);
    const rows = await this.events
      .find({
        dateUtc: { $gte: horizonStart, $lte: horizonEnd },
        importance: { $in: ['HIGH', 'MEDIUM', 'LOW'] },
      })
      .sort({ dateUtc: 1 })
      .lean()
      .exec();

    for (const row of rows) {
      const typeKey = row.eventTypeKey || 'DEFAULT_HIGH';
      const window = settings.windows?.[typeKey] ?? settings.windows?.DEFAULT_HIGH;
      if (!window?.enabled) continue;
      const beforeMs = window.beforeMinutes * 60_000;
      const afterMs = window.afterMinutes * 60_000;
      const windowStart = new Date(row.dateUtc.getTime() - beforeMs);
      const windowEnd = new Date(row.dateUtc.getTime() + afterMs);
      if (now >= windowStart && now <= windowEnd) {
        const filters = await this.dynamic.calendarFilters();
        if (typeKey === 'DEFAULT_HIGH' && filters.blockLowInDefault && row.importance !== 'HIGH') continue;
        if (typeKey !== 'DEFAULT_HIGH' && row.importance === 'LOW') continue;
        return {
          eventId: row.eventId,
          event: row.event,
          importance: row.importance,
          windowEndsAt: windowEnd,
        };
      }
    }
    return null;
  }

  private async nextHighImpactEvent(from: Date) {
    const row = await this.events
      .findOne({ dateUtc: { $gte: from }, importance: { $in: ['HIGH', 'MEDIUM'] } })
      .sort({ dateUtc: 1 })
      .lean()
      .exec();
    if (!row) return null;
    return {
      eventId: row.eventId,
      event: row.event,
      dateUtc: row.dateUtc.toISOString(),
      importance: row.importance,
    };
  }

  private async toPublicSettingsAsync(row: NewsRiskSettingsModel) {
    const limits = await this.dynamic.defaultUserLimits();
    return {
      filterEnabled: row.filterEnabled,
      blockManualDuringNews: row.blockManualDuringNews,
      spreadCheckEnabled: row.spreadCheckEnabled ?? true,
      maxSpreadPrice: row.maxSpreadPrice ?? limits.maxSpreadPrice,
      newsTelegramAlerts: row.newsTelegramAlerts ?? true,
      telegramChatId: row.telegramChatId ?? '',
      volatilityCheckEnabled: row.volatilityCheckEnabled ?? true,
      maxVolatilityRangeRatio: row.maxVolatilityRangeRatio ?? limits.maxVolatilityRangeRatio,
      manualOverrideActive: row.manualOverrideActive,
      manualOverrideUntil: row.manualOverrideUntil?.toISOString() ?? null,
      stalePolicy: row.stalePolicy,
      windows: row.windows,
    };
  }
}

function formatCalendarSyncHint(lastError: string | null | undefined): string {
  if (!lastError?.trim()) return '';
  if (/402|restricted endpoint|subscription/i.test(lastError)) {
    return 'Your calendar API plan does not include economic data (FMP 402). Upgrade FMP, switch NEWS_PROVIDER=trading_economics, or set NEWS_STALE_POLICY=warn/allow.';
  }
  return lastError.length > 220 ? `${lastError.slice(0, 217)}…` : lastError;
}

export class NewsBlockedException extends Error {
  readonly decision: NewsRiskDecision;

  constructor(decision: NewsRiskDecision) {
    super(decision.reason);
    this.name = 'NewsBlockedException';
    this.decision = decision;
  }
}