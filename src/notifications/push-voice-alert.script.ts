/** Roman Marathi + English voice script — slowed for clear TTS. */

const OPEN = 'Laksh dya!';
const FOOTER = 'Trade ghenyapurvi risk tapasa. Ha fakt alert ahe.';

/** TTS-friendly name — XAUUSD / XAU / GOLD → FOREX GOLD (display text unchanged). */
export function voiceSymbolLabel(symbol: string): string {
  const compact = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (
    compact === 'XAUUSD'
    || compact === 'XAU'
    || compact === 'GOLD'
    || compact === 'GOLDUSD'
    || compact === 'XAUUSDM'
  ) {
    return 'FOREX GOLD';
  }
  return symbol.trim().toUpperCase();
}

export function voiceSpeakText(text: string): string {
  return text
    .replace(/\bXAU\s*\/\s*USD\b/gi, 'FOREX GOLD')
    .replace(/\bXAUUSD\b/gi, 'FOREX GOLD')
    .replace(/\b#XAUUSD\b/gi, 'FOREX GOLD');
}

export function joinVoiceAlertParts(parts: string[]): string {
  return parts.map((p) => p.trim()).filter(Boolean).join('. ');
}

/**
 * Plain text-to-speech for news, market-direction and other non-strategy alerts.
 * Speaks the actual title/body text as-is (only XAUUSD→"FOREX GOLD" normalized),
 * with no fixed opening/footer script — unlike the strategy alert builders below.
 */
export function buildPushVoiceSpeech(title: string, body: string): string {
  return joinVoiceAlertParts([
    voiceSpeakText(title.trim()),
    voiceSpeakText(body.trim()),
  ]);
}

/** Intraday-style live forex / gold alert (entry, SL, TP1–3). */
export function buildForexGoldVoiceSpeech(input: {
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  setupNote?: string;
}): string {
  const sym = voiceSymbolLabel(input.symbol);
  const side = input.side === 'BUY' ? 'Buy' : 'Sell';
  const parts = [
    `Attention! ${sym} signal detect झाला आहे.`,
    `${side} side consider करा.`,
    `Live entry ${input.entry} price.`,
    `Stop loss ${input.stopLoss} price.`,
    `Target one ${input.tp1} price.`,
    `Target two ${input.tp2} price.`,
    `Target three ${input.tp3} price.`,
  ];
  const note = input.setupNote?.replace(/ · TP =.*/, '').replace(/ · SL.*/, '').trim();
  if (note) parts.push(`Reason: ${note.slice(0, 120)}.`);
  parts.push('Trade घेण्यापूर्वी confirmation आणि risk तपासा. हा फक्त alert आहे.');
  return parts.join(' ');
}

export function buildForexTargetHitVoiceSpeech(input: {
  label: string;
  side: 'BUY' | 'SELL';
  symbol: string;
  price: number;
}): string {
  const sym = voiceSymbolLabel(input.symbol);
  const isSl = /SL/i.test(input.label);
  const parts = [
    `Attention! ${sym} ${input.side} side.`,
    isSl ? 'Stop loss hit zala.' : `${input.label} target hit zala.`,
    `Price ${input.price}.`,
    'Trade ghenyapurvi risk tapasa. Ha fakt alert ahe.',
  ];
  return parts.join(' ');
}

/** Confirmed TG / forex signal — same flow as intraday buildVoiceAlertSpeech. */
export function buildTgSignalOkVoice(
  symbol: string,
  direction: 'BUY' | 'SELL',
  groupName: string,
  details?: {
    entry?: { type: 'FIXED' | 'ZONE' | 'MARKET'; price: number | null; low: number | null; high: number | null };
    stopLoss?: number;
    targets?: Array<{ target: number; price: number }>;
  },
): string {
  const side = direction === 'BUY' ? 'Buy' : 'Sell';
  const sym = voiceSymbolLabel(symbol);
  const entry = details?.entry;
  const entryLine =
    entry?.type === 'ZONE' && entry.low != null && entry.high != null
      ? `Entry zone ${entry.low} te ${entry.high}.`
      : entry?.type === 'MARKET'
        ? 'Entry market price var.'
        : entry?.price != null
          ? `Entry price ${entry.price}.`
          : '';
  const slLine = details?.stopLoss ? `Stop loss ${details.stopLoss} price.` : '';
  const targetLines = (details?.targets ?? [])
    .slice()
    .sort((a, b) => a.target - b.target)
    .map((t) => `Target ${t.target} ${t.price} price.`);
  return joinVoiceAlertParts([
    `${OPEN} ${sym} signal detect zala ahe.`,
    `${side} side consider kara.`,
    entryLine,
    slLine,
    ...targetLines,
    groupName.trim() ? `Group ${groupName.trim()}.` : '',
    FOOTER,
  ]);
}

export function buildTgProfitBookVoice(
  symbol: string,
  bookPct: number,
  opts?: { bookVolumePct?: number; partial?: boolean; fullCloseRetracePct?: number },
): string {
  const sym = voiceSymbolLabel(symbol);
  const volPct = opts?.bookVolumePct ?? 100;
  const deep = opts?.fullCloseRetracePct;
  const partialLine = deep
    ? `High varun ${deep} percent khali ala, urlele lots full close.`
    : opts?.partial || (volPct > 0 && volPct < 100)
      ? `Position cha ${volPct} percent close zala, urlele hold ahe.`
      : `Profit ${bookPct} percent peak lock, full close retrace var.`;
  return joinVoiceAlertParts([`${OPEN} ${sym}.`, partialLine, FOOTER]);
}

export function buildTgReEntryVoice(symbol: string, direction: 'BUY' | 'SELL', slPoints: number): string {
  const sym = voiceSymbolLabel(symbol);
  return joinVoiceAlertParts([
    `${OPEN} ${sym} ${direction}.`,
    `Profit protect re-entry zali ahe. Stop loss ${slPoints} points.`,
    FOOTER,
  ]);
}

export function buildTgOrderPlacedVoice(
  symbol: string,
  direction: 'BUY' | 'SELL',
  ticket: number,
  pending: boolean,
  volume: number,
): string {
  const sym = voiceSymbolLabel(symbol);
  const pendingBit = pending ? ' Pending order.' : '';
  return joinVoiceAlertParts([
    `${OPEN} Telegram order place zali ahe.`,
    `${sym} ${direction} side.${pendingBit} Ticket ${ticket}. Volume ${volume}.`,
    FOOTER,
  ]);
}

export function buildTgTrailSlVoiceSimple(symbol: string, slPrice: number): string {
  const sym = voiceSymbolLabel(symbol);
  return joinVoiceAlertParts([
    `${OPEN} ${sym}.`,
    `Stop Loss ${slPrice} la trail zala ahe.`,
    FOOTER,
  ]);
}

export function buildTgTargetCompleteVoice(symbol: string, targetNum: 1 | 2 | 3, targetPrice: number): string {
  const sym = voiceSymbolLabel(symbol);
  return joinVoiceAlertParts([
    `${OPEN} ${sym}.`,
    `Target ${targetNum} ${targetPrice} la complete zale ahe.`,
    FOOTER,
  ]);
}

export function buildTgSlHitVoice(symbol: string, slPrice: number): string {
  const sym = voiceSymbolLabel(symbol);
  return joinVoiceAlertParts([
    `${OPEN} ${sym}.`,
    `Stop Loss ${slPrice} la hit zala ahe.`,
    FOOTER,
  ]);
}

export function buildTgManualCloseVoice(accountName: string): string {
  const name = accountName.trim() || 'Broker account';
  return joinVoiceAlertParts([
    `${OPEN} ${name} chi position close zali.`,
    FOOTER,
  ]);
}

export function buildTgOrderActiveVoice(
  symbol: string,
  direction: 'BUY' | 'SELL',
  ticket: number,
  entryPrice: number,
): string {
  const sym = voiceSymbolLabel(symbol);
  return joinVoiceAlertParts([
    `${OPEN} ${sym} position active ahe.`,
    `${direction} side. Entry price ${entryPrice}.`,
    `Ticket ${ticket}. Stop loss watch kara.`,
    FOOTER,
  ]);
}

export function buildTgPositionExitVoice(symbol: string, direction: 'BUY' | 'SELL', ticket: number): string {
  const sym = voiceSymbolLabel(symbol);
  return joinVoiceAlertParts([
    `${OPEN} ${sym} position band zali.`,
    `${direction} ticket ${ticket}.`,
    'Stop loss kinva take profit kinva manual close.',
    FOOTER,
  ]);
}

export function buildTgTradeFailedVoice(symbol: string, reason: string): string {
  const sym = voiceSymbolLabel(symbol);
  return joinVoiceAlertParts([
    `${OPEN} ${sym} trade fail zala.`,
    `${sym} trade fail zala.`,
    reason.slice(0, 160),
    FOOTER,
  ]);
}

export function buildTgRejectedVoice(symbol: string, reason: string): string {
  return joinVoiceAlertParts([
    `${OPEN} Signal reject zala.`,
    reason.slice(0, 160),
    FOOTER,
  ]);
}

export function buildTgTrailSlVoice(
  symbol: string,
  _direction: 'BUY' | 'SELL',
  nextSl: number,
  _prevSl: number,
  _ticket?: number,
): string {
  return buildTgTrailSlVoiceSimple(symbol, nextSl);
}


/** Test push — mirrors priyjit-forex-alert tone (short open + Marathi detect line). */
export function buildVoiceTestSpeech(): string {
  return joinVoiceAlertParts([
    'Attention! Trade Nexus voice test.',
    'Buy signal detect झाला आहे.',
    'Buy side consider करा.',
    'Stop loss trail zala ahe.',
    FOOTER,
  ]);
}