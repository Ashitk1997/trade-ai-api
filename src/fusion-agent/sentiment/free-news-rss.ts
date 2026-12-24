import axios from 'axios';

export interface RssNewsRow {
  title: string;
  url?: string;
  source: string;
  publishedAt?: string;
}

/** Public RSS feeds — no API key, free tier friendly. */
const FREE_FEEDS: { name: string; url: string; topics: ('gold' | 'crypto' | 'forex')[] }[] = [
  {
    name: 'Kitco',
    url: 'https://www.kitco.com/rss/kitconews.rss',
    topics: ['gold'],
  },
  {
    name: 'CoinDesk',
    url: 'https://www.coindesk.com/arc/outboundfeeds/rss/',
    topics: ['crypto'],
  },
  {
    name: 'Cointelegraph',
    url: 'https://cointelegraph.com/rss',
    topics: ['crypto'],
  },
  {
    name: 'FXStreet',
    url: 'https://www.fxstreet.com/rss/news',
    topics: ['forex', 'gold'],
  },
];

function extractTag(block: string, tag: string): string {
  const cdata = new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`, 'i').exec(block);
  if (cdata?.[1]) return cdata[1].trim();
  const plain = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  if (!plain?.[1]) return '';
  return plain[1].replace(/<[^>]+>/g, '').trim();
}

export function parseRss(xml: string, source: string, limit: number): RssNewsRow[] {
  const parts = xml.split(/<item\b/i).slice(1);
  const out: RssNewsRow[] = [];
  for (const block of parts) {
    if (out.length >= limit) break;
    const title = extractTag(block, 'title');
    if (!title) continue;
    let url = extractTag(block, 'link');
    if (!url) {
      const guid = extractTag(block, 'guid');
      if (guid.startsWith('http')) url = guid;
    }
    const pubRaw = extractTag(block, 'pubDate') || extractTag(block, 'published');
    let publishedAt: string | undefined;
    if (pubRaw) {
      const d = new Date(pubRaw);
      if (!Number.isNaN(d.getTime())) publishedAt = d.toISOString();
    }
    out.push({ title, url, source, publishedAt });
  }
  return out;
}

export async function fetchFreeNewsRss(perFeed = 8): Promise<RssNewsRow[]> {
  const results: RssNewsRow[] = [];
  await Promise.all(
    FREE_FEEDS.map(async feed => {
      try {
        const { data } = await axios.get<string>(feed.url, {
          timeout: 12000,
          headers: { 'User-Agent': 'TradingAIAgent/1.0 (rss)' },
          responseType: 'text',
        });
        const xml = typeof data === 'string' ? data : String(data);
        results.push(...parseRss(xml, feed.name, perFeed));
      } catch {
        /* skip failed feed */
      }
    }),
  );
  return results;
}