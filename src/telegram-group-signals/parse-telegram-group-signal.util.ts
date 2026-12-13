import {
  SignalDirection,
  SignalEntryType,
  StandardizedTelegramSignal,
  TelegramIngestKind,
} from './telegram-group-signal.types';

const NUM = String.raw`\d+(?:\.\d+)?`;
/** Prices with optional $ and thousands separators (3,820.5) */
const NUM_FLEX = String.raw`[$€]?\s*(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`;

function parsePriceToken(raw: string): number | undefined {
  const cleaned = raw.replace(/[$€\s,]/g, '');
  if (!cleaned) return undefined;
  const value = Number(cleaned);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export const SKIP_SYMBOLS = new Set([
  'CHALLENGE',
  'ACCOUNT',
  'SIGNAL',
  'SIGNALS',
  'TRADING',
  'FOREX',
  'CRYPTO',
  'JOIN',
  'DAILY',
  'WEEKLY',
  'GROUP',
  'CHANNEL',
]);

export function messageLooksLikeTradeSignal(text: string): boolean {
  const stripped = stripMessageNoise(text);
  if (!stripped || stripped.length < 8) return false;
  const hasSide = /\b(?:BUY|SELL|LONG|SHORT)\b/i.test(stripped);
  const hasMetal = /\b(?:XAUUSD|XAU|GOLD)\b/i.test(stripped) || /#\s*XAU/i.test(stripped);
  const hasSl = /\b(?:SL|STOP\s*LOSS|S\/L)\b/i.test(stripped);
  const hasTp = /\b(?:TP|TARGET)\b/i.test(stripped);
  const hasPrices = /\d{3,5}(?:\.\d+)?/.test(stripped);
  return hasSide && hasPrices && (hasMetal || hasTp || hasSl);
}

function normalizeSide(raw: string): SignalDirection {
  const side = raw.trim().toUpperCase();
  if (side === 'LONG' || side === 'BUY') return 'BUY';
  return 'SELL';
}

export function stripMessageNoise(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
    .replace(/\uFF03/g, '#')
    .replace(/\uFE0F/g, '')
    .replace(/[❌✅🔥💰🎯📈📉🔴🟢🔻]/gu, ' ')
  .replace(/[\u0030-\u0039]\u20E3/g, (m) => m.charAt(0))
  .replace(/\bTP\s*(\d)(?:\uFE0F\u20E3|\u20E3)/gi, 'TP$1 ')
    .replace(/[①②③④⑤⑥⑦⑧⑨⑩]/g, (m) => String('①②③④⑤⑥⑦⑧⑨⑩'.indexOf(m) + 1))
    .replace(/[❶-❿]/g, (m) => String(m.charCodeAt(0) - 0x2775))
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[ \u00A0]+/g, ' ')
    .trim();
}

export function normalizeSymbol(raw: string): string {
  const upper = raw.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '');
  if (upper === 'GOLD' || upper === 'XAU') return 'XAUUSD';
  return upper;
}

export type ParseDraft = {
  symbol?: string;
  direction?: SignalDirection;
  entryType: SignalEntryType;
  entryPrice?: number;
  entryLow?: number;
  entryHigh?: number;
  stopLoss?: number;
  targets: Map<number, number>;
};

function addTarget(draft: ParseDraft, index: number, price: number) {
  if (!Number.isFinite(price) || price <= 0) return;
  draft.targets.set(index, price);
}

function collectTargets(text: string, draft: ParseDraft) {
  const patterns = [
    new RegExp(String.raw`\bTP\s*(\d)\D{0,6}\s*(${NUM_FLEX})`, 'gim'),
    new RegExp(String.raw`\bTP\s*[:：]\s*(\d)\D{0,4}\s*(${NUM_FLEX})`, 'gim'),
    new RegExp(String.raw`\bTARGET\s*(\d)\s*[:：]\s*(${NUM_FLEX})`, 'gim'),
    new RegExp(String.raw`\bT\s*(\d)\s*[:：]?\s*(${NUM_FLEX})`, 'gim'),
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const price = parsePriceToken(match[2]);
      if (price !== undefined) addTarget(draft, Number(match[1]), price);
    }
  }
  let tpSeq = 1;
  const looseTp = text.matchAll(new RegExp(String.raw`\bTP\s+(${NUM_FLEX})\b`, 'gim'));
  for (const match of looseTp) {
    const price = parsePriceToken(match[1]);
    if (price === undefined) continue;
    while (draft.targets.has(tpSeq)) tpSeq += 1;
    addTarget(draft, tpSeq, price);
    tpSeq += 1;
  }
  if (draft.targets.size === 0) {
    const singleTp = text.match(
      new RegExp(String.raw`\bTP\s*[:：]?\s*(${NUM_FLEX})(?!\s*[-–—]\s*\d)`, 'im'),
    );
    const price = singleTp?.[1] ? parsePriceToken(singleTp[1]) : undefined;
    if (price !== undefined) addTarget(draft, 1, price);
  }
}

function parseSl(text: string): number | undefined {
  const patterns = [
    new RegExp(String.raw`\b(?:SL|STOP\s*LOSS|S\/L)\s*[:：]?\s*(${NUM_FLEX})`, 'gim'),
    new RegExp(String.raw`\b(?:SL|STOP\s*LOSS)\s*[:：]?\s*(${NUM_FLEX})\s*[❌✖️]`, 'gim'),
  ];
  for (const re of patterns) {
    const row = re.exec(text);
    if (row?.[1]) return parsePriceToken(row[1]);
  }
  return undefined;
}

function isTradeSymbol(raw: string): boolean {
  const sym = normalizeSymbol(raw);
  return !SKIP_SYMBOLS.has(sym) && sym.length >= 3;
}

function parseHead(text: string, draft: ParseDraft): boolean {
  const symbolPart = String.raw`(?:GOLD|XAUUSD|XAU|[A-Z]{3,12})`;
  const entryTail = String.raw`(?:NOW|MARKET|MKT|ATM|LIMIT|STOP|@|[-–—])?\s*(?<entry>${NUM_FLEX})`;
  const headPatterns = [
    new RegExp(
      String.raw`[#\uFF03]?\s*(?<symbol>${symbolPart})\s+(?<side>BUY|SELL|LONG|SHORT)\s+${entryTail}`,
      'im',
    ),
    new RegExp(
      String.raw`(?<side>BUY|SELL|LONG|SHORT)\s+[#\uFF03]?(?<symbol>${symbolPart})\s+${entryTail}`,
      'im',
    ),
    new RegExp(
      String.raw`(?<side>BUY|SELL|LONG|SHORT)\s+(?<symbol>${symbolPart})\s*[@\s]\s*(?<entry>${NUM_FLEX})`,
      'im',
    ),
    new RegExp(
      String.raw`^\s*[#\uFF03]?\s*(?<symbol>${symbolPart})\s+(?<side>BUY|SELL|LONG|SHORT)\s+${entryTail}`,
      'im',
    ),
    /** e.g. #XAUUSD SELL 3678/83 → entry 3678 */
    new RegExp(
      String.raw`[#\uFF03]?\s*(?<symbol>${symbolPart})\s+(?<side>BUY|SELL|LONG|SHORT)\s+(?<entry>\d{3,5})\s*/\s*\d{1,4}\b`,
      'im',
    ),
    new RegExp(
      String.raw`(?<symbol>${symbolPart})\s+(?<side>BUY|SELL|LONG|SHORT)\s+(?<low>${NUM_FLEX})\s*[-–—]\s*(?<high>${NUM_FLEX})`,
      'im',
    ),
    new RegExp(
      String.raw`(?<side>BUY|SELL|LONG|SHORT)\s+(?:NOW|MARKET|MKT|ATM)\b`,
      'im',
    ),
  ];

  for (const re of headPatterns) {
    const row = text.match(re);
    if (!row?.groups) continue;
    const symbol = row.groups.symbol as string | undefined;
    const side = row.groups.side as string | undefined;
    if (symbol && !isTradeSymbol(symbol)) continue;

    if (symbol && side) {
      draft.symbol = normalizeSymbol(symbol);
      draft.direction = normalizeSide(side);
    } else if (side) {
      draft.direction = normalizeSide(side);
      const symbolNearby = text.match(
        new RegExp(String.raw`\b(?<symbol>${symbolPart})\b`, 'i'),
      );
      if (symbolNearby?.groups?.symbol && isTradeSymbol(symbolNearby.groups.symbol)) {
        draft.symbol = normalizeSymbol(symbolNearby.groups.symbol);
      }
    }

    if (!draft.symbol || !draft.direction) continue;

    if (row.groups.low && row.groups.high) {
      draft.entryType = 'ZONE';
      draft.entryLow = parsePriceToken(row.groups.low);
      draft.entryHigh = parsePriceToken(row.groups.high);
      return true;
    }

    if (row.groups.entry) {
      const entry = parsePriceToken(row.groups.entry);
      if (entry !== undefined) {
        draft.entryType = 'FIXED';
        draft.entryPrice = entry;
        return true;
      }
    }

    if (!row.groups.entry && !row.groups.low) {
      draft.entryType = 'MARKET';
      return true;
    }
  }

  const formatCHead = text.match(
    new RegExp(String.raw`^\s*[#\uFF03]?\s*(?<symbol>${symbolPart})\s+(?<side>BUY|SELL|LONG|SHORT)\b`, 'im'),
  );
  if (formatCHead?.groups && isTradeSymbol(formatCHead.groups.symbol)) {
    draft.symbol = normalizeSymbol(formatCHead.groups.symbol);
    draft.direction = normalizeSide(formatCHead.groups.side);
    const zone = text.match(
      new RegExp(String.raw`\bENTRY\s*[:：]?\s*(?<low>${NUM_FLEX})\s*[-–—]\s*(?<high>${NUM_FLEX})`, 'im'),
    );
    const singleEntry = text.match(
      new RegExp(String.raw`\b(?:ENTRY|OPEN|PRICE)\s*[:：]?\s*(?<entry>${NUM_FLEX})`, 'im'),
    );
    if (zone?.groups) {
      draft.entryType = 'ZONE';
      draft.entryLow = parsePriceToken(zone.groups.low);
      draft.entryHigh = parsePriceToken(zone.groups.high);
      return true;
    }
    if (singleEntry?.groups) {
      draft.entryType = 'FIXED';
      draft.entryPrice = parsePriceToken(singleEntry.groups.entry);
      return true;
    }
    if (/\b(?:NOW|MARKET|MKT|ATM)\b/i.test(text) && (/\b(?:SL|TP)\b/i.test(text))) {
      draft.entryType = 'MARKET';
      return true;
    }
    const afterSide = text.match(
      new RegExp(
        String.raw`^\s*[#\uFF03]?\s*(?<symbol>${symbolPart})\s+(?<side>BUY|SELL|LONG|SHORT)\b[^\d\n]{0,12}\n\s*(?<entry>${NUM_FLEX})`,
        'im',
      ),
    );
    if (afterSide?.groups?.entry) {
      draft.entryType = 'FIXED';
      draft.entryPrice = parsePriceToken(afterSide.groups.entry);
      return true;
    }
  }

  return parseHeadLoose(text, draft);
}

/** Fallback when formatting is messy but symbol, side, and prices are present. */
function parseHeadLoose(text: string, draft: ParseDraft): boolean {
  const pair =
    text.match(/\b(?<symbol>XAUUSD|GOLD|XAU)\b[\s\S]{0,120}?\b(?<side>BUY|SELL|LONG|SHORT)\b/i) ??
    text.match(/\b(?<side>BUY|SELL|LONG|SHORT)\b[\s\S]{0,120}?\b(?<symbol>XAUUSD|GOLD|XAU)\b/i);
  if (!pair?.groups) return false;

  draft.symbol = normalizeSymbol(pair.groups.symbol);
  draft.direction = normalizeSide(pair.groups.side);
  const fromIndex = pair.index ?? 0;
  const tail = text.slice(fromIndex, fromIndex + 240);

  const entryMatch =
    tail.match(
      new RegExp(String.raw`\b(?:BUY|SELL|LONG|SHORT)\b\s*(?:LIMIT|STOP|NOW|MARKET|@|[-–—])?\s*(?<entry>${NUM_FLEX})`, 'i'),
    ) ??
    tail.match(
      new RegExp(String.raw`\b(?:BUY|SELL|LONG|SHORT)\b\s+(?<entry>\d{3,5})\s*/\s*\d{1,4}\b`, 'i'),
    ) ??
    tail.match(new RegExp(String.raw`\b(?:ENTRY|OPEN|PRICE)\s*[:：]?\s*(?<entry>${NUM_FLEX})`, 'i'));

  if (entryMatch?.groups?.entry) {
    const entry = parsePriceToken(entryMatch.groups.entry);
    if (entry !== undefined) {
      draft.entryType = 'FIXED';
      draft.entryPrice = entry;
      return true;
    }
  }

  if (/\b(?:NOW|MARKET|MKT|ATM)\b/i.test(tail) && /\b(?:SL|TP)\b/i.test(text)) {
    draft.entryType = 'MARKET';
    return true;
  }

  return false;
}

export function validateGeometry(draft: ParseDraft): string | undefined {
  if (!draft.symbol || !draft.direction) return 'Missing symbol or direction.';
  if (draft.stopLoss === undefined) return 'Missing stop loss.';
  if (draft.targets.size === 0) return 'Missing at least one take-profit target.';

  const sl = draft.stopLoss;
  const tp1 = draft.targets.get(1) ?? [...draft.targets.values()][0];
  const entry =
    draft.entryType === 'ZONE'
      ? (draft.entryLow! + draft.entryHigh!) / 2
      : draft.entryType === 'MARKET'
        ? undefined
        : draft.entryPrice;

  if (draft.entryType !== 'MARKET' && (entry === undefined || !Number.isFinite(entry))) {
    return 'Missing entry price or zone.';
  }

  if (draft.direction === 'BUY') {
    if (!(sl < tp1)) return 'BUY: stop loss must be below first target.';
    if (entry !== undefined && !(sl < entry)) return 'BUY: stop loss must be below entry.';
    if (entry !== undefined && !(tp1 > entry)) return 'BUY: first target must be above entry.';
  } else {
    if (!(sl > tp1)) return 'SELL: stop loss must be above first target.';
    if (entry !== undefined && !(sl > entry)) return 'SELL: stop loss must be above entry.';
    if (entry !== undefined && !(tp1 < entry)) return 'SELL: first target must be below entry.';
  }
  return undefined;
}

export function parseTelegramGroupSignal(input: {
  text: string;
  groupId: string;
  groupName: string;
  messageId: number;
  senderId: string;
  messageTimestamp: number;
  ingestKind: TelegramIngestKind;
  allowEntryOnly?: boolean;
}): StandardizedTelegramSignal | { rejected: true; reason: string; rawMessage: string } {
  const rawMessage = input.text;
  const text = stripMessageNoise(rawMessage);
  const draft: ParseDraft = { entryType: 'FIXED', targets: new Map() };

  if (!input.allowEntryOnly && !messageLooksLikeTradeSignal(rawMessage)) {
    return {
      rejected: true,
      reason: 'Not a trade signal (needs symbol + side and at least TP or SL).',
      rawMessage,
    };
  }

  if (!parseHead(text, draft)) {
    return {
      rejected: true,
      reason: 'Message does not match a known signal format (check entry/TP/SL lines).',
      rawMessage,
    };
  }

  draft.stopLoss = parseSl(text);
  collectTargets(text, draft);

  const geometry = input.allowEntryOnly
    ? draft.entryType === 'MARKET' || (draft.entryType === 'FIXED' && !draft.entryPrice)
      || (draft.entryType === 'ZONE' && (!draft.entryLow || !draft.entryHigh))
      ? 'Smart Order requires a signal entry price.'
      : undefined
    : validateGeometry(draft);
  if (geometry) {
    return { rejected: true, reason: geometry, rawMessage };
  }

  const targets = [...draft.targets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([target, price]) => ({ target, price }));

  const entry =
    draft.entryType === 'ZONE'
      ? {
          type: 'ZONE' as SignalEntryType,
          price: null,
          low: draft.entryLow ?? null,
          high: draft.entryHigh ?? null,
        }
      : draft.entryType === 'MARKET'
        ? {
            type: 'MARKET' as SignalEntryType,
            price: null,
            low: null,
            high: null,
          }
        : {
            type: 'FIXED' as SignalEntryType,
            price: draft.entryPrice ?? null,
            low: null,
            high: null,
          };

  return {
    symbol: draft.symbol!,
    direction: draft.direction!,
    entry,
    targets,
    stopLoss: draft.stopLoss ?? null,
    source: {
      type: 'TELEGRAM',
      groupId: input.groupId,
      groupName: input.groupName,
      messageId: input.messageId,
      senderId: input.senderId,
      messageTimestamp: input.messageTimestamp,
    },
    status: 'RECEIVED',
    rawMessage,
    ingestKind: input.ingestKind,
  };
}