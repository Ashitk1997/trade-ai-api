import { ALERT_DISCLAIMER, escapeHtml } from '../alerts/alert-messages';
import { PART_LABEL } from '../engine/part-exits';
import { DAY_TF, MONTH_TF, tradePercent, WEEK_TF, YEAR_TF } from './stock-rules';
import type { StockSignal } from './stock.schemas';

/** What happened on one candle, for all stocks. */
export interface StockEvents {
  entries: StockSignal[];
  /** Signals of which one or two parts were just due, with how many. */
  parts: Array<{ signal: StockSignal; count: number }>;
  exits: StockSignal[];
}

const LINE = '━━━━━━━━━━━━━━━━━━━━';
/** Telegram takes 4,096 characters; the HTML tags and the disclaimer need room too. */
const LIMIT = 3_300;
const rs = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const pct = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)}%`;
const NAMES: Record<number, string> = { 60: '1h', [DAY_TF]: '1D', [WEEK_TF]: '1W', [MONTH_TF]: '1M', [YEAR_TF]: '1Y' };
export const timeframeName = (timeframe: number) => NAMES[timeframe] ?? `${timeframe}m`;

const clock = (time: number) => new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
}).format(new Date(time * 1000)).toUpperCase();

const entryLine = (s: StockSignal) =>
  `<b>${escapeHtml(s.symbol)}</b> ${rs(s.entry)} · SL ${rs(s.stopLoss)} (${pct(((s.stopLoss - s.entry) / s.entry) * 100)})`;
const partLine = ({ signal, count }: StockEvents['parts'][number]) => {
  const now = signal.parts.slice(-count);
  const mark = now[now.length - 1];
  const gain = ((mark.price - signal.entry) / signal.entry) * 100 * (signal.side === 'BUY' ? 1 : -1);
  return `<b>${escapeHtml(signal.symbol)}</b> ${rs(mark.price)} (${pct(gain)}) · ${count}/3 at ${now.map((one) => PART_LABEL[one.part] ?? one.part).join(' + ')}`;
};
const exitLine = (s: StockSignal) =>
  `${s.exitReason === 'STOP_LOSS' ? '🛑 SL' : '☁️ Cloud'} <b>${escapeHtml(s.symbol)}</b> ${rs(s.exitPrice ?? 0)} · result ${pct(s.percent ?? tradePercent(s, s.exitPrice ?? s.entry))}`;

/** One digest for a closed candle, in as many messages as Telegram needs; empty when nothing happened. */
export function stockDigest(timeframe: number, closedAt: number, events: StockEvents): string[] {
  const sections: Array<[string, string[]]> = [
    ['🟢 <b>NEW BUY</b>', events.entries.filter((s) => s.side === 'BUY').map(entryLine)],
    ['🔴 <b>WEAK (SELL signal)</b> <i>information only</i>', events.entries.filter((s) => s.side === 'SELL').map(entryLine)],
    ['✂️ <b>BOOK A PART</b>', events.parts.map(partLine)],
    ['🏁 <b>EXIT THE REST</b>', events.exits.map(exitLine)],
  ];
  const head = [`<b>📊 NIFTY 500 · Ichimoku · ${timeframeName(timeframe)}</b>`, `🕐 ${clock(closedAt)} IST`, LINE];
  const messages: string[][] = [];
  let length = 0;
  const add = (line: string) => {
    if (!messages.length || length + line.length > LIMIT) {
      messages.push([...head]);
      length = head.join('\n').length;
    }
    messages[messages.length - 1].push(line);
    length += line.length + 1;
  };
  for (const [title, lines] of sections) {
    if (!lines.length) continue;
    add(`\n${title} (${lines.length})`);
    lines.forEach(add);
  }
  if (messages.length) messages[messages.length - 1].push('', '<i>Alerts only. No order is placed.</i>', LINE, ALERT_DISCLAIMER);
  return messages.map((lines) => lines.join('\n'));
}
