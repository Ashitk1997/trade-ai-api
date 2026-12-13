import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { EconomicNews } from './schemas/economic-news.schema';
import { NewsHistoricalSnapshot } from './schemas/news-historical-snapshot.schema';

@Injectable()
export class NewsBacktestService {
  constructor(
    @InjectModel(NewsHistoricalSnapshot.name) private readonly snapshots: Model<NewsHistoricalSnapshot>,
    @InjectModel(EconomicNews.name) private readonly events: Model<EconomicNews>,
  ) {}

  async summary(days = 90) {
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - Math.max(7, days));
    const rows = await this.snapshots.find({ eventTimestampUtc: { $gte: since } }).lean().exec();
    const eventIds = rows.map((r) => r.eventId);
    const meta = await this.events.find({ eventId: { $in: eventIds } }).select({ eventId: 1, eventTypeKey: 1, event: 1 }).lean().exec();
    const typeById = new Map(meta.map((m) => [m.eventId, m.eventTypeKey ?? 'DEFAULT_HIGH']));

    const buckets = new Map<
      string,
      { count: number; avgFavorable: number; avgAdverse: number; bullish: number; bearish: number }
    >();

    for (const row of rows) {
      const key = typeById.get(row.eventId) ?? 'DEFAULT_HIGH';
      const prev = buckets.get(key) ?? { count: 0, avgFavorable: 0, avgAdverse: 0, bullish: 0, bearish: 0 };
      prev.count += 1;
      prev.avgFavorable += row.maxFavorableMove ?? 0;
      prev.avgAdverse += row.maxAdverseMove ?? 0;
      if (row.goldDirection === 'GOLD_BULLISH') prev.bullish += 1;
      if (row.goldDirection === 'GOLD_BEARISH') prev.bearish += 1;
      buckets.set(key, prev);
    }

    const byEventType = [...buckets.entries()].map(([eventTypeKey, stats]) => ({
      eventTypeKey,
      samples: stats.count,
      avgMaxFavorableMove: stats.count ? round(stats.avgFavorable / stats.count) : 0,
      avgMaxAdverseMove: stats.count ? round(stats.avgAdverse / stats.count) : 0,
      bullishRate: stats.count ? round((stats.bullish / stats.count) * 100) : 0,
      bearishRate: stats.count ? round((stats.bearish / stats.count) * 100) : 0,
    }));

    return {
      days,
      totalSnapshots: rows.length,
      byEventType,
      snapshots: rows.map((row) => ({
        eventId: row.eventId,
        eventName: row.eventName,
        eventTimestampUtc: row.eventTimestampUtc.toISOString(),
        actualAtRelease: row.actualAtRelease,
        forecastAtRelease: row.forecastAtRelease,
        goldDirection: row.goldDirection,
        impactScore: row.impactScore,
        maxFavorableMove: row.maxFavorableMove,
        maxAdverseMove: row.maxAdverseMove,
        xauPriceBeforeRelease: row.xauPriceBeforeRelease,
        xauPriceAfter5m: row.xauPriceAfter5m,
        xauPriceAfter15m: row.xauPriceAfter15m,
        xauPriceAfter30m: row.xauPriceAfter30m,
      })),
    };
  }
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}