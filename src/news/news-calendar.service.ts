import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { NewsConfigService } from './news-config.service';
import { formatEventLocal, istDayBoundsUtc } from './news-timezone.util';
import { EconomicNews } from './schemas/economic-news.schema';
import type { NewsImportance } from './news-provider.types';

export type PublicEconomicEvent = {
  eventId: string;
  event: string;
  country: string;
  currency: string;
  dateUtc: string;
  dateLocal: string;
  timeLocal: string;
  importance: NewsImportance;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  revisedPrevious: string | null;
  status: string;
  source: string;
  lastUpdated: string;
  eventTypeKey: string;
};

@Injectable()
export class NewsCalendarService {
  constructor(
    @InjectModel(EconomicNews.name) private readonly events: Model<EconomicNews>,
    private readonly newsConfig: NewsConfigService,
  ) {}

  async list(input: {
    from?: Date;
    to?: Date;
    importance?: NewsImportance[];
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, input.page ?? 1);
    const limit = Math.min(100, Math.max(1, input.limit ?? 30));
    const filter = this.buildFilter(input);
    const [rows, total] = await Promise.all([
      this.events.find(filter).sort({ dateUtc: 1 }).skip((page - 1) * limit).limit(limit).lean().exec(),
      this.events.countDocuments(filter).exec(),
    ]);
    return {
      items: rows.map((row) => this.toPublic(row)),
      page,
      limit,
      total,
    };
  }

  async today() {
    const tz = this.newsConfig.timezone();
    const { start, end } = istDayBoundsUtc(new Date(), tz);
    return this.list({ from: start, to: end, limit: 100, page: 1 });
  }

  async upcoming(days = 7) {
    const from = new Date();
    const to = new Date();
    to.setUTCDate(to.getUTCDate() + Math.max(1, days));
    return this.list({ from, to, limit: 100, page: 1 });
  }

  async history(days = 14) {
    const to = new Date();
    const from = new Date();
    from.setUTCDate(from.getUTCDate() - Math.max(1, days));
    return this.list({ from, to, limit: 100, page: 1 });
  }

  async byId(eventId: string) {
    const row = await this.events.findOne({ eventId }).lean().exec();
    if (!row) throw new NotFoundException('Economic event not found.');
    return this.toPublic(row);
  }

  private buildFilter(input: {
    from?: Date;
    to?: Date;
    importance?: NewsImportance[];
    status?: string;
    search?: string;
  }): Record<string, unknown> {
    const filter: Record<string, unknown> = {};
    if (input.from || input.to) {
      const dateUtc: Record<string, Date> = {};
      if (input.from) dateUtc.$gte = input.from;
      if (input.to) dateUtc.$lte = input.to;
      filter.dateUtc = dateUtc;
    }
    if (input.importance?.length) filter.importance = { $in: input.importance };
    if (input.status) filter.status = input.status;
    if (input.search?.trim()) {
      filter.event = { $regex: input.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    }
    return filter;
  }

  private toPublic(row: EconomicNews | (EconomicNews & { _id?: unknown })): PublicEconomicEvent {
    const tz = this.newsConfig.timezone();
    const local = formatEventLocal(row.dateUtc, tz);
    return {
      eventId: row.eventId,
      event: row.event,
      country: row.country,
      currency: row.currency,
      dateUtc: row.dateUtc.toISOString(),
      dateLocal: local.date,
      timeLocal: local.time,
      importance: row.importance,
      actual: row.actual,
      forecast: row.forecast,
      previous: row.previous,
      revisedPrevious: row.revisedPrevious,
      status: row.status,
      source: row.source,
      lastUpdated: row.lastUpdated.toISOString(),
      eventTypeKey: row.eventTypeKey,
    };
  }
}