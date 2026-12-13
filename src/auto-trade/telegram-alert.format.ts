import { formatPriceString } from '../candlestick-strategies/core/pip-calculation.util';
import { StrategyId } from '../strategies/strategy.types';
import { pricePointsToPips } from './profit-protect.util';

const TP_HIT_CELEBRATION = '✅🔥🔥🚀🚀😍😍🦅🦅💸💸🎉🎉';

function tpHitOrdinal(label: string): string | null {
  const match = /^TP(\d)/i.exec(label);
  if (!match) return null;
  const n = Number(match[1]);
  if (n === 1) return '1 ST';
  if (n === 2) return '2 ND';
  if (n === 3) return '3 RD';
  return `${n} TH`;
}

/** Pips from entry to the configured TP level (not tick fill price). */
function tpTargetPips(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  label: string,
  targets: { tp1: number; tp2: number; tp3: number },
): number {
  const match = /^TP(\d)/i.exec(label);
  if (!match) return 0;
  const n = Number(match[1]);
  const target = n === 1 ? targets.tp1 : n === 2 ? targets.tp2 : targets.tp3;
  const points = side === 'BUY' ? target - entry : entry - target;
  return Math.round(pricePointsToPips(Math.max(0, points), symbol));
}

const KEYCAP = ['0\u20e3', '1\u20e3', '2\u20e3', '3\u20e3', '4\u20e3', '5\u20e3', '6\u20e3', '7\u20e3', '8\u20e3', '9\u20e3'];
const GOLD_DIVIDER = '━━━━━━━━━━━━━━━━━━━━';
const TP_CIRCLED = ['①', '②', '③'] as const;

function formatIstClock(date = new Date()): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

function goldSetupLine(
  note: string | undefined,
  side: 'BUY' | 'SELL',
  opts?: { strategyLabel?: string; goldH4Default?: boolean },
): string | null {
  if (note && (/manual test/i.test(note) || /MT5 filled/i.test(note))) return null;
  if (note && /red H4/i.test(note)) return '📊  H4 signal  ·  Red close → next H4 open';
  if (note && /green H4/i.test(note)) return '📊  H4 signal  ·  Green close → next H4 open';
  if (note) {
    const trimmed = note
      .replace(/ · TP =.*/, '')
      .replace(/ · SL.*/, '')
      .trim();
    if (trimmed) return `📊  ${trimmed}`;
  }
  if (opts?.strategyLabel) return `📊  ${opts.strategyLabel}`;
  if (opts?.goldH4Default) {
    if (side === 'BUY') return '📊  H4 signal  ·  Red close → next H4 open';
    return '📊  H4 signal  ·  Green close → next H4 open';
  }
  return null;
}

const GOLD_DISCLAIMER = [
  'Not SEBI registered. Educational only — not investment advice.',
  'Trading involves risk. No guaranteed profits. Trade at your own risk.',
  'We are not responsible for losses. No refund policy.',
].join('\n');

/** Premium Gold Scalp Telegram alert (HTML). */
export function formatTelegramGoldScalpAlert(input: {
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  setupNote?: string;
  /** When true, omit the H4 setup line (e.g. /test_buy). */
  skipSetupLine?: boolean;
  strategyLabel?: string;
  /** Default H4 red/green setup line when note is empty (Gold Scalp). */
  goldH4Default?: boolean;
  alertOnly?: boolean;
  showDisclaimer?: boolean;
  sentAt?: Date;
}): string {
  const sym = input.symbol.trim().toUpperCase();
  const entry = formatAlertPrice(input.symbol, input.entry);
  const sl = formatAlertPrice(input.symbol, input.stopLoss);
  const t1 = formatAlertPrice(input.symbol, input.tp1);
  const t2 = formatAlertPrice(input.symbol, input.tp2);
  const t3 = formatAlertPrice(input.symbol, input.tp3);
  const sideEmoji = input.side === 'BUY' ? '🟢' : '🔴';
  const clock = formatIstClock(input.sentAt ?? new Date());

  const setup = input.skipSetupLine
    ? null
    : goldSetupLine(input.setupNote, input.side, {
      strategyLabel: input.strategyLabel,
      goldH4Default: input.goldH4Default,
    });
  const blocks: string[] = [
    '<b>🥇 GOLD SCALP SIGNAL</b>',
    GOLD_DIVIDER,
    '',
    `<b>#${escapeTelegramHtml(sym)}</b>  ${sideEmoji}  <b>${input.side}</b>  <b>${entry}</b>`,
    '',
    `Stop Loss       <b>${sl}</b>  ❌`,
    '',
    GOLD_DIVIDER,
    '<b>🎯  TARGETS</b>',
    GOLD_DIVIDER,
    '',
    `TP${TP_CIRCLED[0]}  <b>${t1}</b>`,
    '',
    `TP${TP_CIRCLED[1]}  <b>${t2}</b>`,
    '',
    `TP${TP_CIRCLED[2]}  <b>${t3}</b>`,
    '',
    GOLD_DIVIDER,
    `🕐  <b>${escapeTelegramHtml(clock)}</b>  ·  IST`,
    ...(setup ? [`<i>${escapeTelegramHtml(setup)}</i>`, ''] : []),
    GOLD_DIVIDER,
  ];

  if (input.alertOnly) {
    blocks.push('', '🔕  <i>Alert only — no automatic order placed.</i>', '');
  }

  if (input.showDisclaimer !== false) {
    blocks.push(
      '⚠️  <b>DISCLAIMER</b>',
      ...GOLD_DISCLAIMER.split('\n').map((line) => `<i>${escapeTelegramHtml(line)}</i>`),
    );
  }

  return blocks.join('\n');
}

export function formatTelegramGoldTargetHitReply(input: {
  label: string;
  side: 'BUY' | 'SELL';
  symbol: string;
  price: number;
  entry: number;
  tp1: number;
  tp2: number;
  tp3: number;
  strategyLabel?: string;
}): string {
  const sym = input.symbol.trim().toUpperCase();
  const px = formatAlertPrice(input.symbol, input.price);
  const isSl = input.label === 'SL HIT' || input.label === 'SL';
  if (isSl) {
    const title = input.strategyLabel?.trim() || 'TRADE ALERT';
    return [
      `<b>🥇 ${escapeTelegramHtml(title)}</b>`,
      `<b>#${escapeTelegramHtml(sym)}</b>  ·  SL HIT ❌`,
      `<b>${input.side}</b>  @  <b>${px}</b>`,
    ].join('\n');
  }
  const ordinal = tpHitOrdinal(input.label);
  if (ordinal) {
    const pips = tpTargetPips(input.symbol, input.side, input.entry, input.label, {
      tp1: input.tp1,
      tp2: input.tp2,
      tp3: input.tp3,
    });
    return `${ordinal} TP DONE WITH ${pips} PIPS ${TP_HIT_CELEBRATION}`;
  }
  return `✅ ${escapeTelegramHtml(input.label)}  @  <b>${px}</b>`;
}

function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function formatAlertPrice(symbol: string, value: number): string {
  return formatPriceString(symbol, value);
}

/** Live signal — compact hashtag header, keycap TPs, SL ❌ (no strategy reason). */
export function formatTelegramSignalAlert(input: {
  strategyId: StrategyId;
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  /** When set (local / TELEGRAM_ALERT_SHOW_STRATEGY), shown under the headline. */
  strategyLabel?: string;
}): string {
  const sym = input.symbol.trim().toUpperCase();
  const entry = formatAlertPrice(input.symbol, input.entry);
  const sl = formatAlertPrice(input.symbol, input.stopLoss);
  const t1 = formatAlertPrice(input.symbol, input.tp1);
  const t2 = formatAlertPrice(input.symbol, input.tp2);
  const t3 = formatAlertPrice(input.symbol, input.tp3);
  const sideTag = input.side === 'BUY'
    ? `<b>🟢 BUY</b>`
    : `<b>🔴 SELL</b>`;
  const headline = `<b>#${escapeTelegramHtml(sym)}</b> ${sideTag} <b>${entry}</b>`;
  const strategyLine = input.strategyLabel
    ? `<i>Strategy</i> <b>${escapeTelegramHtml(input.strategyLabel)}</b>`
    : null;
  return [
    headline,
    ...(strategyLine ? ['', strategyLine] : []),
    '',
    `TP${KEYCAP[1]} ${t1}`,
    '',
    `TP${KEYCAP[2]} ${t2}`,
    '',
    `TP${KEYCAP[3]} ${t3}`,
    '',
    `SL ${sl}❌`,
  ].join('\n');
}

export function formatTelegramTargetHitReply(input: {
  label: string;
  side: 'BUY' | 'SELL';
  strategyKey: string;
  symbol: string;
  price: number;
  strategyLabel?: string;
}): string {
  const isSl = input.label === 'SL HIT' || input.label === 'SL';
  const sym = input.symbol.trim().toUpperCase();
  const px = formatAlertPrice(input.symbol, input.price);
  const strategySuffix = input.strategyLabel
    ? `\n<i>Strategy</i> <b>${escapeTelegramHtml(input.strategyLabel)}</b>`
    : '';
  if (isSl) {
    return `#${escapeTelegramHtml(sym)} · SL HIT ❌\n<b>${input.side}</b> @ ${px}${strategySuffix}`;
  }
  const tpMatch = /^TP(\d)/i.exec(input.label);
  const keycap = tpMatch ? KEYCAP[Number(tpMatch[1])] ?? '' : '';
  const banner = keycap ? `TP${keycap} HIT ✅` : `✅ ${escapeTelegramHtml(input.label)}`;
  return `#${escapeTelegramHtml(sym)} · ${banner}\n<b>${input.side}</b> @ ${px}${strategySuffix}`;
}
