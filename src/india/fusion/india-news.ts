import { parseRss, RssNewsRow } from '../../fusion-agent/sentiment/free-news-rss';

/** Free Indian market RSS feeds; no key needed. A feed that fails is skipped. */
export const INDIA_NEWS_FEEDS = [
  { name: 'ET Markets', url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms' },
  { name: 'Business Standard', url: 'https://www.business-standard.com/rss/markets-106.rss' },
  { name: 'Mint', url: 'https://www.livemint.com/rss/markets' },
  { name: 'BusinessLine', url: 'https://www.thehindubusinessline.com/markets/feeder/default.rss' },
];

/** Headlines older than this do not count. */
export const NEWS_MAX_AGE_HOURS = 8;
const CACHE_MS = 10 * 60_000;

let cache: { at: number; rows: Promise<RssNewsRow[]> } | undefined;

/** Recent headlines of all feeds, newest first, read at most every 10 minutes. */
export function indiaHeadlines(now = Date.now()): Promise<RssNewsRow[]> {
  if (cache && now - cache.at < CACHE_MS) return cache.rows;
  const rows = fetchAll(now);
  cache = { at: now, rows };
  rows.catch(() => { cache = undefined; });
  return rows;
}

async function fetchAll(now: number): Promise<RssNewsRow[]> {
  const parts = await Promise.all(INDIA_NEWS_FEEDS.map(async (feed) => {
    try {
      const response = await fetch(feed.url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TradeAIPro RSS reader)', Accept: 'application/rss+xml, text/xml' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) return [];
      return parseRss(await response.text(), feed.name, 40);
    } catch {
      return [];
    }
  }));
  const oldest = now - NEWS_MAX_AGE_HOURS * 3_600_000;
  const seen = new Set<string>();
  return parts.flat()
    .filter((row) => {
      const at = row.publishedAt ? Date.parse(row.publishedAt) : NaN;
      if (!Number.isFinite(at) || at < oldest) return false;
      const key = row.title.toLowerCase().replace(/\W+/g, ' ').trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Date.parse(b.publishedAt ?? '') - Date.parse(a.publishedAt ?? ''));
}
