import sharp from 'sharp';
import { formatPriceString } from '../candlestick-strategies/core/pip-calculation.util';
import { dayTitle } from '../india/alerts/alert-report';
import { escapeHtml } from '../india/alerts/alert-messages';
import { FOREX_EXIT_SHORT, forexTag } from './forex-alert-messages';
import { forexHigh } from './forex-alert-rules';
import { ForexAlertSignal } from './forex-alert.schemas';

/** One entered signal in the daily report. No lots or money: the alerts show pips only. */
export interface ForexReportRow {
  time: string;
  code: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: string;
  exit?: string;
  result: string;
  pips?: number;
  high?: string;
  highPips?: number;
}

export interface ForexDailyReport {
  day: string;
  rows: ForexReportRow[];
  cancelled: number;
  trades: number;
  wins: number;
  pips: number;
  /** HIGH pips over the trades that have one. */
  highPips?: number;
  /** Still open when the report was made: not in the totals. */
  open: number;
}

const istTime = (at?: Date) => (at
  ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(at).toUpperCase()
  : '');

/** Signals entered on one IST day, by entry time; cancelled setups of that day only counted. */
export function buildForexReport(day: string, signals: ForexAlertSignal[]): ForexDailyReport {
  const entered = signals
    .filter((s) => s.entryAt && (s.status === 'OPEN' || s.status === 'CLOSED'))
    .sort((a, b) => a.entryAt!.getTime() - b.entryAt!.getTime());
  const rows = entered.map((s): ForexReportRow => ({
    ...(() => {
      const { high, highPips } = forexHigh(s);
      return high === undefined ? {} : { high: formatPriceString(s.symbol, high), highPips };
    })(),
    time: istTime(s.entryAt),
    code: forexTag(s),
    symbol: s.symbol,
    side: s.side,
    entry: formatPriceString(s.symbol, s.entry),
    exit: s.exitPrice === undefined ? undefined : formatPriceString(s.symbol, s.exitPrice),
    result: s.status === 'OPEN' ? 'Open' : `${FOREX_EXIT_SHORT[s.exitReason ?? ''] ?? s.exitReason ?? ''}${s.target1Done ? ' (TP1 ✓)' : ''}`,
    pips: s.status === 'CLOSED' ? s.pips : undefined,
  }));
  const closed = rows.filter((row) => row.pips !== undefined);
  return {
    day,
    rows,
    cancelled: signals.filter((s) => s.status === 'CANCELLED').length,
    trades: rows.length,
    wins: closed.filter((row) => row.pips! > 0).length,
    pips: Math.round(closed.reduce((sum, row) => sum + row.pips!, 0) * 10) / 10,
    open: rows.length - closed.length,
    ...(() => {
      const withHigh = rows.filter((row) => row.highPips !== undefined);
      return withHigh.length ? { highPips: Math.round(withHigh.reduce((sum, row) => sum + row.highPips!, 0) * 10) / 10 } : {};
    })(),
  };
}

const GREEN = '#34d399';
const RED = '#f87171';
const GOLD = '#f5c451';
const FONT = 'Segoe UI, DejaVu Sans, Noto Sans, Arial, sans-serif';
const signed = (value: number) => `${value < 0 ? '−' : value > 0 ? '+' : ''}${Math.abs(Math.round(value * 10) / 10)}`;
const toneOf = (value?: number) => (value === undefined || value === 0 ? '#cbd5e1' : value > 0 ? GREEN : RED);

/** The report as an SVG card (dark, like the India report). */
export function forexReportSvg(report: ForexDailyReport): string {
  const W = 1360;
  const pad = 48;
  const rowH = 58;
  const tableTop = 330;
  const footTop = tableTop + 52 + Math.max(1, report.rows.length) * rowH + 28;
  const H = footTop + 170;
  const closed = report.trades - report.open;
  const rate = closed > 0 ? Math.round((report.wins / closed) * 100) : 0;
  const text = (x: number, y: number, value: string, size: number, fill: string, weight = 400, anchor = 'start') =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeHtml(value)}</text>`;

  const tiles = [
    { label: 'TOTAL PIPS', value: signed(report.pips), color: toneOf(report.pips) },
    { label: 'TRADES', value: String(report.trades), color: '#e2e8f0' },
    { label: 'WINS', value: `${report.wins} / ${closed}`, color: '#e2e8f0' },
    { label: 'WIN RATE', value: `${rate}%`, color: rate >= 50 ? GREEN : closed ? RED : '#e2e8f0' },
    { label: 'HIGH PIPS', value: report.highPips === undefined ? '—' : signed(report.highPips), color: GOLD },
  ];
  const tileW = (W - pad * 2 - (tiles.length - 1) * 18) / tiles.length;
  const tileSvg = tiles.map((tile, i) => {
    const x = pad + i * (tileW + 18);
    return `<rect x="${x}" y="170" width="${tileW}" height="118" rx="16" fill="#111c2e" stroke="#22324a"/>
      ${text(x + 24, 210, tile.label, 16, '#8aa0bd', 600)}
      ${text(x + 24, 262, tile.value, 38, tile.color, 700)}`;
  }).join('\n');

  const cols = [
    { label: 'TIME', x: pad + 20, anchor: 'start' },
    { label: 'STRATEGY', x: pad + 150, anchor: 'start' },
    { label: 'TRADE', x: pad + 270, anchor: 'start' },
    { label: 'ENTRY', x: pad + 560, anchor: 'end' },
    { label: 'EXIT', x: pad + 690, anchor: 'end' },
    { label: 'RESULT', x: pad + 715, anchor: 'start' },
    { label: 'HIGH', x: pad + 1080, anchor: 'end' },
    { label: 'PIPS', x: W - pad - 20, anchor: 'end' },
  ];
  const head = `<rect x="${pad}" y="${tableTop}" width="${W - pad * 2}" height="44" rx="10" fill="#16233a"/>
    ${cols.map((c) => text(c.x, tableTop + 29, c.label, 15, '#8aa0bd', 700, c.anchor)).join('')}`;
  const body = report.rows.length
    ? report.rows.map((row, i) => {
      const y = tableTop + 52 + i * rowH;
      const mid = y + rowH / 2 + 7;
      const resultColor = row.result.startsWith('TP2') ? GREEN : row.result.startsWith('SL') ? RED : '#cbd5e1';
      return `${i % 2 === 0 ? `<rect x="${pad}" y="${y}" width="${W - pad * 2}" height="${rowH}" rx="8" fill="#0f1a2b"/>` : ''}
        ${text(cols[0].x, mid, row.time, 19, '#cbd5e1')}
        ${text(cols[1].x, mid, row.code, 19, GOLD, 700)}
        ${text(cols[2].x, mid, `${row.symbol} ${row.side}`, 19, row.side === 'BUY' ? GREEN : RED, 600)}
        ${text(cols[3].x, mid, row.entry, 19, '#cbd5e1', 400, 'end')}
        ${text(cols[4].x, mid, row.exit ?? '—', 19, '#cbd5e1', 400, 'end')}
        ${text(cols[5].x, mid, row.result, 19, resultColor, 600)}
        ${text(cols[6].x, mid, row.high === undefined ? '—' : `${row.high} · ${signed(row.highPips!)}`, 19, GOLD, 600, 'end')}
        ${text(cols[7].x, mid, row.pips === undefined ? '—' : signed(row.pips), 19, toneOf(row.pips), 700, 'end')}`;
    }).join('\n')
    : text(W / 2, tableTop + 52 + 36, 'No trade was entered on this day.', 19, '#8aa0bd', 400, 'middle');

  const notes = [
    report.cancelled ? `${report.cancelled} setup${report.cancelled === 1 ? '' : 's'} cancelled before the entry` : '',
    report.open ? `${report.open} still open (not in the totals)` : '',
    'Gold: 1 pip = 0.10',
    'HIGH = best price after the entry, before the exit',
  ].filter(Boolean).join('   ·   ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b1424"/><stop offset="1" stop-color="#070d18"/></linearGradient>
    <linearGradient id="band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#34d399"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect x="0" y="0" width="${W}" height="8" fill="url(#band)"/>
  ${text(pad, 78, 'FOREX · GOLD', 20, GOLD, 700)}
  ${text(pad, 126, 'Daily Alerts Report', 40, '#f8fafc', 700)}
  ${text(W - pad, 78, dayTitle(report.day), 22, '#e2e8f0', 600, 'end')}
  ${tileSvg}
  ${head}
  ${body}
  ${text(pad, footTop, notes, 16, '#8aa0bd')}
  <line x1="${pad}" y1="${footTop + 26}" x2="${W - pad}" y2="${footTop + 26}" stroke="#22324a"/>
  ${text(pad, footTop + 60, 'DISCLAIMER', 15, GOLD, 700)}
  ${text(pad, footTop + 88, 'Not SEBI registered. Educational only — not investment advice. Trading involves risk. No guaranteed profits.', 15, '#8aa0bd')}
  ${text(pad, footTop + 112, 'Trade at your own risk. We are not responsible for losses. No refund policy. Past results do not promise future results.', 15, '#8aa0bd')}
</svg>`;
}

export async function forexReportPng(report: ForexDailyReport): Promise<Buffer> {
  return sharp(Buffer.from(forexReportSvg(report))).png().toBuffer();
}
