import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { NewsSentimentService } from '../sentiment/news-sentiment.service';
import { NewsEvent, NewsEventDocument } from './schemas/news-event.schema';
import { NEWS_SYMBOLS, newsFingerprint, scoreNewsImpact, symbolsForHeadline } from './news-impact.util';
import { TelegramService } from '../alerts/telegram.service';
import { SettingsService } from '../settings/settings.service';

@Injectable()
export class NewsService {
  private readonly logger = new Logger(NewsService.name);

  constructor(
    @InjectModel(NewsEvent.name) private readonly model: Model<NewsEvent>,
    private readonly newsSentiment: NewsSentimentService,
    private readonly telegram: TelegramService,
    private readonly fusionSettings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  private freshMinutes(): number {
    return Number(this.config.get('NEWS_FRESH_MINUTES') ?? 10);
  }

  private minImpactScore(): number {
    const level = (this.config.get('NEWS_MIN_IMPACT') ?? 'medium').toString().toLowerCase();
    if (level === 'high') return 65;
    if (level === 'low') return 25;
    return 40;
  }

  /** Feed of one user: only headlines about symbols that are on for them. */
  async listForOwner(ownerId: string, limit = 80, symbol?: string) {
    const { visible } = await this.fusionSettings.symbolView(ownerId);
    const wanted = (symbol ? [symbol.toUpperCase()] : [...NEWS_SYMBOLS]).filter(visible);
    if (!wanted.length) return [];
    const rows = await this.list(limit, wanted);
    return rows.map((row) => ({ ...row, symbols: (row.symbols ?? []).filter(visible) }));
  }

  async list(limit = 80, symbol?: string | string[]) {
    const filter = Array.isArray(symbol) ? { symbols: { $in: symbol } } : symbol ? { symbols: symbol.toUpperCase() } : {};
    const rows = await this.model.find(filter).sort({ publishedAt: -1, firstSeenAt: -1 }).limit(limit).lean();
    const freshWindowMs = this.freshMinutes() * 60 * 1000;
    const now = Date.now();
    return rows.map(r => ({
      ...r,
      isNew: now - new Date(r.firstSeenAt).getTime() <= freshWindowMs,
      minutesAgo: r.publishedAt
        ? Math.max(0, Math.round((now - new Date(r.publishedAt).getTime()) / 60000))
        : undefined,
    }));
  }

  async pollAndAlert(): Promise<{ ingested: number; alerted: number }> {
    if (this.config.get('FUSION_AGENT_NEWS_ALERTS') === 'false') {
      return { ingested: 0, alerted: 0 };
    }

    const items = await this.newsSentiment.fetchAllFeed();
    const now = Date.now();
    const freshMin = this.freshMinutes();
    const minScore = this.minImpactScore();
    let ingested = 0;
    let alerted = 0;

    for (const item of items) {
      const fp = newsFingerprint(item.url, item.title);
      const { impact, impactScore, impactNoteEn, impactNoteMr } = scoreNewsImpact(item.title, item.sentiment);
      const symbols = symbolsForHeadline(item.title);
      const publishedAt = item.publishedAt ? new Date(item.publishedAt) : undefined;
      const minutesSincePub = publishedAt ? (now - publishedAt.getTime()) / 60000 : 999;

      const existing = await this.model.findOne({ fingerprint: fp }).lean();
      const isNew = !existing;

      const payload = {
        title: item.title,
        source: item.source,
        url: item.url,
        publishedAt,
        sentiment: item.sentiment,
        impact,
        impactScore,
        impactNoteEn,
        impactNoteMr,
        symbols,
        lastSeenAt: new Date(),
      };

      let doc: NewsEventDocument;
      if (isNew) {
        doc = await this.model.create({
          fingerprint: fp,
          firstSeenAt: new Date(),
          ...payload,
        });
        ingested++;
      } else {
        doc = (await this.model.findOneAndUpdate(
          { fingerprint: fp },
          { $set: payload },
          { returnDocument: 'after' },
        ))!;
      }

      const freshEnough = minutesSincePub <= freshMin;
      const impactOk = impactScore >= minScore;
      const shouldAlert = isNew && freshEnough && impactOk && !doc.alertSentAt;

      if (shouldAlert) {
        if (this.config.get('TELEGRAM_BOT_TOKEN')) {
          const chats = await this.fusionSettings.listTelegramBroadcastChats('news', ({ visible }) => {
            const shown = (doc.symbols ?? []).filter(visible);
            return shown.length ? shown : null;
          });
          for (const { chatId, symbols: shown } of chats) {
            await this.telegram.sendNewsAlert(
              {
                title: doc.title,
                source: doc.source,
                url: doc.url,
                impact: doc.impact,
                impactScore: doc.impactScore,
                symbols: shown,
                impactNoteMr: doc.impactNoteMr,
                impactNoteEn: doc.impactNoteEn,
                minutesAgo: Math.round(minutesSincePub),
              },
              chatId,
            );
          }
        }
        doc.alertSentAt = new Date();
        await doc.save();
        alerted++;
      }
    }

    if (ingested || alerted) {
      this.logger.log(`News poll: new=${ingested}, alerts=${alerted}`);
    }
    return { ingested, alerted };
  }
}