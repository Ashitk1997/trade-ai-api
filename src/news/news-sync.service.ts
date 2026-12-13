import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { classifyNewsEventType } from './news-event-patterns';
import { NewsConfigService } from './news-config.service';
import type { ProviderCalendarRow } from './news-provider.types';
import { EconomicNews } from './schemas/economic-news.schema';
import { NewsSyncState } from './schemas/news-sync-state.schema';
import { NewsImpactService } from './news-impact.service';
import { NewsDynamicConfigService } from './news-dynamic-config.service';

@Injectable()
export class NewsSyncService {
  private readonly logger = new Logger(NewsSyncService.name);
  private syncing = false;

  constructor(
    @InjectModel(EconomicNews.name) private readonly events: Model<EconomicNews>,
    @InjectModel(NewsSyncState.name) private readonly syncState: Model<NewsSyncState>,
    private readonly newsConfig: NewsConfigService,
    private readonly impact: NewsImpactService,
    private readonly dynamic: NewsDynamicConfigService,
  ) {}

  async syncNow(): Promise<{ upserted: number; error?: string }> {
    if (this.syncing) return { upserted: 0 };
    if (!this.newsConfig.isConfigured()) {
      await this.touchState({ error: 'NEWS_API_KEY not configured.' });
      return { upserted: 0, error: 'unconfigured' };
    }
    this.syncing = true;
    const attemptAt = new Date();
    try {
      const provider = this.newsConfig.activeProvider();
      const horizon = await this.dynamic.syncHorizon();
      const from = new Date();
      from.setUTCDate(from.getUTCDate() - horizon.lookbackDays);
      const to = new Date();
      to.setUTCDate(to.getUTCDate() + horizon.lookaheadDays);
      const rows = await this.fetchWithRetry(provider, from, to);
      const { upserted, reanalyzeIds } = await this.upsertRows(rows);
      if (reanalyzeIds.length) {
        void this.impact.recalculateForEventIds(reanalyzeIds);
      }
      await this.touchState({
        successAt: new Date(),
        attemptAt,
        provider: provider.id,
        upserted,
        error: undefined,
      });
      return { upserted };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`News sync failed: ${message}`);
      await this.touchState({ attemptAt, error: message.slice(0, 500) });
      return { upserted: 0, error: message };
    } finally {
      this.syncing = false;
    }
  }

  async providerStatus() {
    const state = await this.syncState.findOne({ key: 'global' }).lean().exec();
    const lastSuccess = state?.lastSuccessAt;
    const staleMs = this.newsConfig.staleMaxAgeMs();
    const horizonStart = new Date(Date.now() - 3 * 24 * 60 * 60_000);
    const horizonEnd = new Date(Date.now() + 14 * 24 * 60 * 60_000);
    const eventsInDb = await this.events.countDocuments({
      dateUtc: { $gte: horizonStart, $lte: horizonEnd },
    });
    const staleByAge = !lastSuccess || Date.now() - lastSuccess.getTime() > staleMs;
    /** Block only when sync is old AND there is no usable calendar in Mongo (cached fallback). */
    const stale = staleByAge && eventsInDb === 0;
    return {
      configured: this.newsConfig.isConfigured(),
      provider: this.newsConfig.providerName(),
      lastSuccessAt: lastSuccess?.toISOString() ?? null,
      lastAttemptAt: state?.lastAttemptAt?.toISOString() ?? null,
      lastError: state?.lastError ?? null,
      eventsUpserted: state?.eventsUpserted ?? 0,
      eventsInDb,
      staleByAge,
      stale,
      staleMaxAgeMs: staleMs,
      syncIntervalMs: this.newsConfig.syncIntervalMs(),
      timezone: this.newsConfig.timezone(),
    };
  }

  private async fetchWithRetry(
    provider: { fetchRange: (a: Date, b: Date) => Promise<ProviderCalendarRow[]> },
    from: Date,
    to: Date,
  ): Promise<ProviderCalendarRow[]> {
    let lastError: unknown;
    for (let i = 0; i < 3; i += 1) {
      try {
        return await provider.fetchRange(from, to);
      } catch (error) {
        lastError = error;
        await sleep(500 * 2 ** i);
      }
    }
    throw lastError;
  }

  private async upsertRows(rows: ProviderCalendarRow[]): Promise<{ upserted: number; reanalyzeIds: string[] }> {
    let count = 0;
    const reanalyzeIds: string[] = [];
    for (const row of rows) {
      const existing = await this.events.findOne({ eventId: row.eventId }).lean().exec();
      const eventTypeKey = classifyNewsEventType(row.event);
      const dataChanged =
        !existing
        || existing.actual !== row.actual
        || existing.forecast !== row.forecast
        || existing.status !== row.status;
      await this.events.updateOne(
        { eventId: row.eventId },
        {
          $set: {
            eventId: row.eventId,
            event: row.event,
            country: row.country,
            currency: row.currency,
            dateUtc: row.dateUtc,
            importance: row.importance,
            actual: row.actual,
            forecast: row.forecast,
            previous: row.previous,
            revisedPrevious: row.revisedPrevious,
            status: row.status,
            source: row.source,
            lastUpdated: new Date(),
            eventTypeKey,
          },
        },
        { upsert: true },
      );
      if (dataChanged) reanalyzeIds.push(row.eventId);
      count += 1;
    }
    return { upserted: count, reanalyzeIds };
  }

  private async touchState(input: {
    successAt?: Date;
    attemptAt?: Date;
    provider?: string;
    upserted?: number;
    error?: string;
  }) {
    await this.syncState.updateOne(
      { key: 'global' },
      {
        $set: {
          lastAttemptAt: input.attemptAt ?? new Date(),
          ...(input.successAt ? { lastSuccessAt: input.successAt, lastError: null } : {}),
          ...(input.error !== undefined ? { lastError: input.error || null } : {}),
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.upserted !== undefined ? { eventsUpserted: input.upserted } : {}),
        },
      },
      { upsert: true },
    );
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}