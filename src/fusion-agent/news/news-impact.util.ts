import { createHash } from 'crypto';

export type NewsImpactLevel = 'low' | 'medium' | 'high';

const HIGH_KW = [
  'fed', 'fomc', 'powell', 'rate cut', 'rate hike', 'cpi', 'inflation', 'nfp', 'payroll', 'jobs report',
  'war', 'missile', 'sanction', 'default', 'bank collapse', 'etf approval', 'etf reject', 'sec ', 'hack',
  'liquidat', 'flash crash', 'emergency', 'intervention', 'geopolit',
];
const MED_KW = [
  'gold', 'xau', 'bitcoin', 'btc', 'crypto', 'dollar', 'dxy', 'treasury', 'yield', 'opec', 'tariff', 'china', 'ukraine',
];

export function newsFingerprint(url?: string, title?: string): string {
  const raw = (url?.trim() || title?.trim() || '').toLowerCase();
  return createHash('sha1').update(raw).digest('hex').slice(0, 24);
}

/** Symbols a headline can be tagged with. */
export const NEWS_SYMBOLS = ['XAUUSD', 'BTCUSD'] as const;

export function symbolsForHeadline(title: string): string[] {
  const t = title.toLowerCase();
  const out = new Set<string>();
  if (/gold|xau|fed|dollar|dxy|inflation|cpi|nfp|geopolit|war|safe haven|rate/.test(t)) out.add('XAUUSD');
  if (/bitcoin|btc|crypto|ethereum|eth |etf|sec.*crypto|binance|coinbase/.test(t)) out.add('BTCUSD');
  if (!out.size) return ['XAUUSD', 'BTCUSD'];
  return [...out];
}

export function scoreNewsImpact(title: string, sentiment: number): {
  impact: NewsImpactLevel;
  impactScore: number;
  impactNoteEn: string;
  impactNoteMr: string;
} {
  const t = title.toLowerCase();
  let score = Math.min(45, Math.abs(sentiment) * 1.2);
  let matched: string[] = [];
  for (const k of HIGH_KW) {
    if (t.includes(k)) {
      score += 18;
      matched.push(k);
    }
  }
  for (const k of MED_KW) {
    if (t.includes(k)) score += 8;
  }
  score = Math.min(100, Math.round(score));
  let impact: NewsImpactLevel = 'low';
  if (score >= 65) impact = 'high';
  else if (score >= 40) impact = 'medium';

  const bias = sentiment >= 10 ? 'bullish' : sentiment <= -10 ? 'bearish' : 'mixed';
  const topics = matched.length ? matched.slice(0, 3).join(', ') : 'macro / headline flow';
  const impactNoteEn = `${impact.toUpperCase()} impact (${score}/100). Likely ${bias} bias. Topics: ${topics}. Watch XAUUSD & BTCUSD volatility in next 5–15 min.`;
  const impactNoteMr =
    impact === 'high'
      ? `जास्त परिणाम (${score}/100) — पुढच्या ५–१५ मिनिटांत ${bias === 'bullish' ? 'वर' : bias === 'bearish' ? 'खाली' : 'हालचाल'} वाढू शकते. ${topics}`
      : impact === 'medium'
        ? `मध्यम परिणाम (${score}/100) — लक्ष ठेवा, TP/SL tight. ${topics}`
        : `कमी परिणाम (${score}/100) — मुख्य signal सोबत पहा.`;

  return { impact, impactScore: score, impactNoteEn, impactNoteMr };
}