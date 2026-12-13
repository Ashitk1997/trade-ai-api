import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { MarketConfirmation } from './news-market-confirmation.service';
import { EconomicNews } from './schemas/economic-news.schema';
import { NewsHistoricalSnapshot } from './schemas/news-historical-snapshot.schema';
import type { AggregatedImpact } from './news-impact-scoring.util';

@Injectable()
export class NewsHistoricalService {
  constructor(
    @InjectModel(NewsHistoricalSnapshot.name) private readonly snapshots: Model<NewsHistoricalSnapshot>,
    @InjectModel(EconomicNews.name) private readonly events: Model<EconomicNews>,
  ) {}

  async captureFromAnalysis(
    event: EconomicNews | (EconomicNews & { _id?: unknown }),
    aggregated: AggregatedImpact,
    market: MarketConfirmation,
  ) {
    if (!event.actual) return null;
    const capturedAt = new Date();
    await this.snapshots.updateOne(
      { eventId: event.eventId },
      {
        $set: {
          eventId: event.eventId,
          eventName: event.event,
          eventTimestampUtc: event.dateUtc,
          forecastAtRelease: event.forecast,
          previousAtRelease: event.previous,
          actualAtRelease: event.actual,
          revisedPreviousAtRelease: event.revisedPrevious,
          xauPriceBeforeRelease: market.priceAtRelease,
          xauPriceAfter5m: market.priceAfter5m,
          xauPriceAfter15m: market.priceAfter15m,
          xauPriceAfter30m: market.priceAfter30m,
          maxFavorableMove: market.maxFavorableMove,
          maxAdverseMove: market.maxAdverseMove,
          goldDirection: aggregated.goldDirection,
          impactScore: aggregated.impactScore,
          capturedAt,
        },
      },
      { upsert: true },
    );
    return { eventId: event.eventId, capturedAt: capturedAt.toISOString() };
  }

  async list(page = 1, limit = 30) {
    const lim = Math.min(100, Math.max(1, limit));
    const pg = Math.max(1, page);
    const [rows, total] = await Promise.all([
      this.snapshots.find().sort({ eventTimestampUtc: -1 }).skip((pg - 1) * lim).limit(lim).lean().exec(),
      this.snapshots.countDocuments().exec(),
    ]);
    return {
      items: rows.map((row) => this.toPublic(row)),
      page: pg,
      limit: lim,
      total,
    };
  }

  async byEventId(eventId: string) {
    const row = await this.snapshots.findOne({ eventId }).lean().exec();
    if (!row) throw new NotFoundException('Historical snapshot not found.');
    return this.toPublic(row);
  }

  private toPublic(row: NewsHistoricalSnapshot | (NewsHistoricalSnapshot & { _id?: unknown })) {
    return {
      eventId: row.eventId,
      eventName: row.eventName,
      eventTimestampUtc: row.eventTimestampUtc.toISOString(),
      forecastAtRelease: row.forecastAtRelease,
      previousAtRelease: row.previousAtRelease,
      actualAtRelease: row.actualAtRelease,
      revisedPreviousAtRelease: row.revisedPreviousAtRelease,
      xauPriceBeforeRelease: row.xauPriceBeforeRelease ?? null,
      xauPriceAfter5m: row.xauPriceAfter5m ?? null,
      xauPriceAfter15m: row.xauPriceAfter15m ?? null,
      xauPriceAfter30m: row.xauPriceAfter30m ?? null,
      maxFavorableMove: row.maxFavorableMove ?? null,
      maxAdverseMove: row.maxAdverseMove ?? null,
      goldDirection: row.goldDirection ?? null,
      impactScore: row.impactScore ?? null,
      capturedAt: row.capturedAt.toISOString(),
    };
  }
}