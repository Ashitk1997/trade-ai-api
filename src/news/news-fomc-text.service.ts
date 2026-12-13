import { Injectable, Logger } from '@nestjs/common';
import { scoreFomcText, type FomcTone } from './news-fomc-tone.util';

import { NewsDynamicConfigService } from './news-dynamic-config.service';

@Injectable()
export class NewsFomcTextService {
  private readonly logger = new Logger(NewsFomcTextService.name);
  private cache?: { fetchedAt: number; items: Array<{ title: string; pubDate: Date; body: string }> };

  constructor(private readonly dynamic: NewsDynamicConfigService) {}

  async toneNearEvent(eventUtc: Date): Promise<{ tone: FomcTone; note: string } | null> {
    const fomc = await this.dynamic.fomcConfig();
    const items = await this.loadFeed(fomc.rssUrl, fomc.cacheMinutes);
    const hrs = fomc.eventWindowHours * 60 * 60_000;
    const windowStart = eventUtc.getTime() - hrs;
    const windowEnd = eventUtc.getTime() + hrs;
    const matches = items.filter((i) => i.pubDate.getTime() >= windowStart && i.pubDate.getTime() <= windowEnd);
    if (!matches.length) return null;
    const combined = matches.map((m) => `${m.title}\n${m.body}`).join('\n');
    return scoreFomcText(combined);
  }

  private async loadFeed(
    rssUrl: string,
    cacheMinutes: number,
  ): Promise<Array<{ title: string; pubDate: Date; body: string }>> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < cacheMinutes * 60_000) return this.cache.items;
    try {
      const response = await fetch(rssUrl, {
        headers: { 'User-Agent': 'TradeNexusAI/1.0' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) return this.cache?.items ?? [];
      const xml = await response.text();
      const items = parseRssItems(xml);
      this.cache = { fetchedAt: now, items };
      return items;
    } catch (error) {
      this.logger.warn(`Fed RSS fetch failed: ${error instanceof Error ? error.message : error}`);
      return this.cache?.items ?? [];
    }
  }
}

function parseRssItems(xml: string): Array<{ title: string; pubDate: Date; body: string }> {
  const items: Array<{ title: string; pubDate: Date; body: string }> = [];
  const chunks = xml.split(/<item>/i).slice(1);
  for (const chunk of chunks) {
    const title = extractTag(chunk, 'title') ?? '';
    const pub = extractTag(chunk, 'pubDate') ?? extractTag(chunk, 'dc:date') ?? '';
    const desc = extractTag(chunk, 'description') ?? '';
    const d = pub ? new Date(pub) : null;
    if (!d || Number.isNaN(d.getTime())) continue;
    items.push({ title, pubDate: d, body: stripHtml(desc) });
  }
  return items;
}

function extractTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i');
  const m = block.match(re);
  return m?.[1]?.trim() ?? null;
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}