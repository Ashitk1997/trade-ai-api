import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { evaluateFundamental, type FundamentalInput } from './news-fundamental-rules';
import { aggregateImpact } from './news-impact-scoring.util';
import type { ImpactBias } from './news-impact.types';
import { NewsMarketConfirmationService } from './news-market-confirmation.service';
import { NewsHistoricalService } from './news-historical.service';
import { NewsFomcTextService } from './news-fomc-text.service';
import { classifyNewsEventType } from './news-event-patterns';
import { NewsDynamicConfigService } from './news-dynamic-config.service';
import { EconomicNews } from './schemas/economic-news.schema';
import { NewsImpact } from './schemas/news-impact.schema';
import { buildSurpriseScenarios, type PreReleaseOutlook } from './news-pre-release-outlook.util';

@Injectable()
export class NewsImpactService {
  private readonly logger = new Logger(NewsImpactService.name);

  constructor(
    @InjectModel(EconomicNews.name) private readonly events: Model<EconomicNews>,
    @InjectModel(NewsImpact.name) private readonly impacts: Model<NewsImpact>,
    private readonly market: NewsMarketConfirmationService,
    private readonly snapshots: NewsHistoricalService,
    private readonly fomcText: NewsFomcTextService,
    private readonly dynamic: NewsDynamicConfigService,
  ) {}

  async analyzeEventId(eventId: string) {
    const event = await this.events.findOne({ eventId }).lean().exec();
    if (!event) throw new NotFoundException('Economic event not found.');
    return this.analyzeEvent(event);
  }

  /** Pre-release gold bias: historical reactions, live macro tape, FOMC tone, surprise scenarios. */
  async buildPreReleaseOutlook(event: EconomicNews): Promise<PreReleaseOutlook> {
    let fomcTone: FundamentalInput['fomcTone'];
    let fomcToneNote: string | undefined;
    if (classifyNewsEventType(event.event) === 'FOMC') {
      const tone = await this.fomcText.toneNearEvent(event.dateUtc);
      fomcTone = tone?.tone;
      fomcToneNote = tone?.note;
    }
    const fundamental = evaluateFundamental({
      event: event.event,
      importance: event.importance,
      actual: null,
      forecast: event.forecast,
      previous: event.previous,
      fomcTone,
      fomcToneNote,
    });
    const eventTypeKey = event.eventTypeKey ?? classifyNewsEventType(event.event);
    const historical = await this.historicalBias(eventTypeKey, event.eventId);
    const marketRaw = await this.market.preReleaseSentiment(4);
    const [weights, strengthThresholds] = await Promise.all([
      this.dynamic.impactWeights(),
      this.dynamic.strengthThresholds(),
    ]);
    const aggregated = aggregateImpact(fundamental, historical, {
      dxyBias: marketRaw.dxy?.bias,
      dxyScore: marketRaw.dxy?.score,
      dxyNote: marketRaw.dxy?.note,
      yieldBias: marketRaw.yield10y?.bias,
      yieldScore: marketRaw.yield10y?.score,
      yieldNote: marketRaw.yield10y?.note,
      xauBias: marketRaw.xauusd?.bias,
      xauScore: marketRaw.xauusd?.score,
      xauNote: marketRaw.xauusd?.note,
    }, { weights, strengthThresholds });
    return {
      ...aggregated,
      scenarios: buildSurpriseScenarios(event),
    };
  }

  async analyzeEvent(event: EconomicNews | (EconomicNews & { _id?: unknown })) {
    let fomcTone: FundamentalInput['fomcTone'];
    let fomcToneNote: string | undefined;
    if (classifyNewsEventType(event.event) === 'FOMC') {
      const tone = await this.fomcText.toneNearEvent(event.dateUtc);
      fomcTone = tone?.tone;
      fomcToneNote = tone?.note;
    }
    const fundamental = evaluateFundamental({
      event: event.event,
      importance: event.importance,
      actual: event.actual,
      forecast: event.forecast,
      previous: event.previous,
      fomcTone,
      fomcToneNote,
    });

    const historical = await this.historicalBias(event.eventTypeKey ?? 'DEFAULT_HIGH', event.eventId);
    const minConfirm = await this.dynamic.marketConfirmMinMinutes();
    const [weights, strengthThresholds] = await Promise.all([
      this.dynamic.impactWeights(),
      this.dynamic.strengthThresholds(),
    ]);
    const marketRaw = fundamental.confirmedPostRelease
      ? await this.market.confirmAfterRelease(event.dateUtc, minConfirm)
      : {};

    const aggregated = aggregateImpact(fundamental, historical, {
      dxyBias: marketRaw.dxy?.bias,
      dxyScore: marketRaw.dxy?.score,
      dxyNote: marketRaw.dxy?.note,
      yieldBias: marketRaw.yield10y?.bias,
      yieldScore: marketRaw.yield10y?.score,
      yieldNote: marketRaw.yield10y?.note,
      xauBias: marketRaw.xauusd?.bias,
      xauScore: marketRaw.xauusd?.score,
      xauNote: marketRaw.xauusd?.note,
    }, { weights, strengthThresholds });

    const analyzedAt = new Date();
    const doc = await this.impacts.findOneAndUpdate(
      { eventId: event.eventId },
      {
        $set: {
          eventId: event.eventId,
          eventTypeKey: event.eventTypeKey,
          goldDirection: aggregated.goldDirection,
          impactStrength: aggregated.impactStrength,
          impactScore: aggregated.impactScore,
          componentScores: aggregated.componentScores,
          dataCompleteness: aggregated.dataCompleteness,
          fundamentalAnalysis: aggregated.fundamentalAnalysis,
          marketConfirmation: aggregated.marketConfirmation,
          technicalConfirmation: aggregated.technicalConfirmation,
          confidenceLabel: aggregated.confidenceLabel,
          analyzedAt,
          priceAtRelease: marketRaw.priceAtRelease,
          priceAfter5m: marketRaw.priceAfter5m,
          priceAfter15m: marketRaw.priceAfter15m,
        },
      },
      { upsert: true, returnDocument: 'after' },
    ).lean().exec();

    if (fundamental.confirmedPostRelease && event.actual) {
      void this.snapshots.captureFromAnalysis(event, aggregated, marketRaw);
    }

    return this.toPublic(doc!, event);
  }

  async recalculateForEventIds(eventIds: string[]) {
    for (const eventId of eventIds) {
      try {
        await this.analyzeEventId(eventId);
      } catch (error) {
        this.logger.warn(`Impact analyze failed for ${eventId}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  async recalculateReleasedSince(since: Date) {
    const rows = await this.events
      .find({ status: 'RELEASED', lastUpdated: { $gte: since } })
      .select({ eventId: 1 })
      .lean()
      .exec();
    await this.recalculateForEventIds(rows.map((r) => r.eventId));
  }

  async getByEventId(eventId: string) {
    const impact = await this.impacts.findOne({ eventId }).lean().exec();
    if (!impact) throw new NotFoundException('News impact not found.');
    const event = await this.events.findOne({ eventId }).lean().exec();
    return this.toPublic(impact, event ?? undefined);
  }

  async listLatest(page = 1, limit = 20) {
    const lim = Math.min(50, Math.max(1, limit));
    const pg = Math.max(1, page);
    const [rows, total] = await Promise.all([
      this.impacts.find().sort({ analyzedAt: -1 }).skip((pg - 1) * lim).limit(lim).lean().exec(),
      this.impacts.countDocuments().exec(),
    ]);
    const eventIds = rows.map((r) => r.eventId);
    const events = await this.events.find({ eventId: { $in: eventIds } }).lean().exec();
    const byId = new Map(events.map((e) => [e.eventId, e]));
    return {
      items: rows.map((row) => this.toPublic(row, byId.get(row.eventId))),
      page: pg,
      limit: lim,
      total,
    };
  }

  async listHistory(days = 14, page = 1, limit = 30) {
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - Math.max(1, days));
    const lim = Math.min(100, Math.max(1, limit));
    const pg = Math.max(1, page);
    const filter = { analyzedAt: { $gte: since } };
    const [rows, total] = await Promise.all([
      this.impacts.find(filter).sort({ analyzedAt: -1 }).skip((pg - 1) * lim).limit(lim).lean().exec(),
      this.impacts.countDocuments(filter).exec(),
    ]);
    return {
      items: rows.map((row) => this.toPublic(row)),
      page: pg,
      limit: lim,
      total,
    };
  }

  private async historicalBias(eventTypeKey: string, excludeEventId: string) {
    const prior = await this.impacts
      .find({ eventTypeKey, eventId: { $ne: excludeEventId } })
      .sort({ analyzedAt: -1 })
      .limit(8)
      .lean()
      .exec();
    if (prior.length < 2) {
      return { available: false, note: 'Insufficient historical impact samples.' };
    }
    let bull = 0;
    let bear = 0;
    for (const row of prior) {
      if (row.goldDirection === 'GOLD_BULLISH') bull += 1;
      else if (row.goldDirection === 'GOLD_BEARISH') bear += 1;
    }
    const bias: ImpactBias = bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : 'NEUTRAL';
    const score = Math.min(100, Math.round((Math.abs(bull - bear) / prior.length) * 100));
    return {
      available: true,
      bias,
      score,
      note: `Historical ${eventTypeKey}: ${bull} bullish vs ${bear} bearish of ${prior.length} samples.`,
    };
  }

  private toPublic(
    impact: NewsImpact | (NewsImpact & { _id?: unknown }),
    event?: EconomicNews | (EconomicNews & { _id?: unknown }),
  ) {
    return {
      eventId: impact.eventId,
      eventName: event?.event,
      eventDateUtc: event?.dateUtc?.toISOString(),
      goldDirection: impact.goldDirection,
      impactStrength: impact.impactStrength,
      impactScore: impact.impactScore,
      componentScores: impact.componentScores,
      dataCompleteness: impact.dataCompleteness,
      fundamentalAnalysis: impact.fundamentalAnalysis,
      marketConfirmation: impact.marketConfirmation,
      technicalConfirmation: impact.technicalConfirmation,
      confidenceLabel: impact.confidenceLabel,
      analyzedAt: impact.analyzedAt.toISOString(),
      priceAtRelease: impact.priceAtRelease ?? null,
      priceAfter5m: impact.priceAfter5m ?? null,
      priceAfter15m: impact.priceAfter15m ?? null,
    };
  }
}