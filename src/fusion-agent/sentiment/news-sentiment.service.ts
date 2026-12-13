import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { fetchFreeNewsRss } from './free-news-rss';

export interface NewsItem {
  title: string;
  source?: string;
  url?: string;
  publishedAt?: string;
  sentiment: number;
}

@Injectable()
export class NewsSentimentService {
  private readonly logger = new Logger(NewsSentimentService.name);
  private cryptoPanicDisabledUntil = 0;
  private lastCryptoPanicLog = 0;
  private cryptoPanicCache: { at: number; items: NewsItem[] } | null = null;
  private finnhubCache: { at: number; items: NewsItem[] } | null = null;

  constructor(private readonly config: ConfigService) {}

  private newsCacheMs(): number {
    return Number(this.config.get('NEWS_FETCH_CACHE_SEC') ?? 90) * 1000;
  }

  private cryptoPanicEnabled(): boolean {
    const v = this.config.get<string>('CRYPTOPANIC_ENABLED');
    if (v === 'false' || v === '0') return false;
    return Boolean(this.config.get<string>('CRYPTOPANIC_AUTH_TOKEN'));
  }

  private scoreHeadline(title: string, bullish: string[], bearish: string[]): number {
    const t = title.toLowerCase();
    let s = 0;
    for (const w of bullish) if (t.includes(w)) s += 15;
    for (const w of bearish) if (t.includes(w)) s -= 15;
    return Math.max(-50, Math.min(50, s));
  }

  private freeRssEnabled(): boolean {
    const v = this.config.get<string>('NEWS_FREE_RSS');
    return v !== 'false' && v !== '0';
  }

  private async fetchFreeRss(): Promise<NewsItem[]> {
    if (!this.freeRssEnabled()) return [];
    try {
      const rows = await fetchFreeNewsRss(8);
      const goldBull = ['gold', 'rally', 'safe haven'];
      const goldBear = ['drop', 'fall', 'dollar up'];
      const btcBull = ['surge', 'rally', 'etf', 'approval', 'record'];
      const btcBear = ['drop', 'hack', 'ban', 'crash'];
      return rows.map(r => ({
        title: r.title,
        url: r.url,
        source: `${r.source} (free RSS)`,
        publishedAt: r.publishedAt,
        sentiment: this.scoreHeadline(r.title, [...goldBull, ...btcBull], [...goldBear, ...btcBear]),
      }));
    } catch (e) {
      this.logger.warn(`Free RSS: ${(e as Error).message}`);
      return [];
    }
  }

  /** Deduped feed — free RSS + optional Finnhub/CryptoPanic (free API keys). */
  async fetchAllFeed(): Promise<NewsItem[]> {
    const [freeRss, cp, finnhub] = await Promise.all([this.fetchFreeRss(), this.fetchCryptoPanic(), this.fetchFinnhub()]);
    const byKey = new Map<string, NewsItem>();
    for (const item of [...freeRss, ...cp, ...finnhub]) {
      const key = (item.url || item.title).toLowerCase();
      if (!byKey.has(key)) byKey.set(key, item);
    }
    return [...byKey.values()].sort((a, b) => {
      const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
      const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
      return tb - ta;
    });
  }

  async fetchForSymbol(symbol: string): Promise<{ score: number; items: NewsItem[] }> {
    const items: NewsItem[] = [];
    const free = await this.fetchFreeRss();
    if (symbol === 'BTCUSD') {
      items.push(...free.filter(i => /bitcoin|btc|crypto|eth|etf/i.test(i.title)));
    } else if (symbol === 'XAUUSD') {
      items.push(...free.filter(i => /gold|xau|fed|dollar|inflation|forex|rate/i.test(i.title)));
    }
    if (symbol === 'BTCUSD' || symbol === 'XAUUSD') {
      const cp = await this.fetchCryptoPanic();
      items.push(...cp.filter(i => symbol === 'BTCUSD' || /gold|xau|fed|dollar|inflation/i.test(i.title)));
    }
    const finnhub = await this.fetchFinnhub();
    items.push(...finnhub);

    if (!items.length) return { score: 0, items: [] };
    const score = items.reduce((a, b) => a + b.sentiment, 0) / items.length;
    return { score: Math.max(-50, Math.min(50, score)), items: items.slice(0, 15) };
  }

  private async fetchCryptoPanic(): Promise<NewsItem[]> {
    if (!this.cryptoPanicEnabled()) return [];
    if (Date.now() < this.cryptoPanicDisabledUntil) return this.cryptoPanicCache?.items ?? [];
    if (this.cryptoPanicCache && Date.now() - this.cryptoPanicCache.at < this.newsCacheMs()) {
      return this.cryptoPanicCache.items;
    }
    const token = this.config.get<string>('CRYPTOPANIC_AUTH_TOKEN');
    if (!token) return [];
    try {
      const { data } = await axios.get('https://cryptopanic.com/api/v1/posts/', {
        params: { auth_token: token, public: 'true', kind: 'news' },
        timeout: 15000,
      });
      const results = data?.results ?? [];
      const items = results.slice(0, 10).map((r: { title: string; url: string; published_at: string; source?: { title: string } }) => ({
        title: r.title,
        url: r.url,
        publishedAt: r.published_at,
        source: r.source?.title,
        sentiment: this.scoreHeadline(r.title, ['etf', 'surge', 'rally', 'bull', 'approval', 'inflow'], ['hack', 'ban', 'crash', 'sec sue', 'dump', 'outflow']),
      }));
      this.cryptoPanicCache = { at: Date.now(), items };
      return items;
    } catch (e) {
      const status = axios.isAxiosError(e) ? e.response?.status : undefined;
      if (status === 403 || status === 401) {
        const pauseMin = Number(this.config.get('CRYPTOPANIC_COOLDOWN_MIN') ?? 30);
        this.cryptoPanicDisabledUntil = Date.now() + pauseMin * 60 * 1000;
      }
      if (Date.now() - this.lastCryptoPanicLog > 120_000) {
        this.logger.warn(
          `CryptoPanic failed (${(e as Error).message}). Using RSS/Finnhub only. Fix token or set CRYPTOPANIC_ENABLED=false.`,
        );
        this.lastCryptoPanicLog = Date.now();
      }
      return this.cryptoPanicCache?.items ?? [];
    }
  }

  private async fetchFinnhub(): Promise<NewsItem[]> {
    const key = this.config.get<string>('FINNHUB_API_KEY');
    if (!key) return [];
    if (this.finnhubCache && Date.now() - this.finnhubCache.at < this.newsCacheMs()) {
      return this.finnhubCache.items;
    }
    try {
      const { data } = await axios.get('https://finnhub.io/api/v1/news', {
        params: { category: 'general', token: key },
        timeout: 15000,
      });
      const rows = Array.isArray(data) ? data.slice(0, 12) : [];
      const goldBull = ['gold', 'xau', 'safe haven', 'geopolit'];
      const goldBear = ['strong dollar', 'rate hike', 'fed hawk', 'dxy'];
      const btcBull = ['bitcoin', 'btc', 'crypto rally', 'etf'];
      const btcBear = ['crypto crackdown', 'bitcoin drop', 'btc sell'];
      const items = rows.map((r: { headline: string; source: string; url: string; datetime: number }) => {
        const h = r.headline || '';
        const sentiment = this.scoreHeadline(h, [...goldBull, ...btcBull], [...goldBear, ...btcBear]);
        return {
          title: h,
          source: r.source,
          url: r.url,
          publishedAt: new Date(r.datetime * 1000).toISOString(),
          sentiment,
        };
      });
      this.finnhubCache = { at: Date.now(), items };
      return items;
    } catch (e) {
      if (Date.now() - this.lastCryptoPanicLog > 120_000) {
        this.logger.warn(`Finnhub: ${(e as Error).message}`);
      }
      return this.finnhubCache?.items ?? [];
    }
  }
}