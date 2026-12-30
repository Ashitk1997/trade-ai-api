import sharp from 'sharp';
import { alertHigh, contract, escapeHtml, EXIT_SHORT, exitPremium, optionPoints, tag } from './alert-messages';
import { AlertSignal } from './alert.schemas';

/** One entered alert in the daily report. Points are option premium points, both halves averaged after TP1. */
export interface ReportRow {
  time: string;
  code: string;
  contract: string;
  entry?: number;
  exit?: number;
  result: string;
  points?: number;
  /** One lot's quantity (the report is always for 1 lot); undefined before the option was known. */
  lotSize?: number;
  /** Points × one lot's size, whatever lots the alert was set to; undefined without a lot size or an option price. */
  rupees?: number;
  /** Highest option price from the entry to the exit, and its points and 1-lot rupees; undefined for older alerts. */
  high?: number;
  highPoints?: number;
  highRupees?: number;
}

export interface DailyReport {
  day: string;
  rows: ReportRow[];
  cancelled: number;
  trades: number;
  wins: number;
  points: number;
  rupees: number;
  /** 1-lot rupees had every trade been sold at its high (rows with a high only); undefined when none has one. */
  highRupees?: number;
  /** Rows without an option price: not in the totals. */
  unpriced: number;
}

/**
 * One lot's quantity when the alert has none (no option was found at the entry): NIFTY 65, BANKNIFTY 30, SENSEX 20.
 * The option's own lot size, read from the broker at the entry, comes first; change these when the exchange does.
 */
export const DEFAULT_LOT_SIZE: Record<string, number> = { NIFTY: 65, BANKNIFTY: 30, SENSEX: 20 };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const istTime = (at?: Date) => (at
  ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(at).toUpperCase()
  : '');

/** "Mon, 21 Dec 2026" */
export function dayTitle(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return `${DAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** The report of one day's signals: entered ones as rows (by entry time), cancelled setups only counted. */
export function buildReport(day: string, signals: AlertSignal[]): DailyReport {
  const entered = signals
    .filter((s) => s.entryAt && (s.status === 'OPEN' || s.status === 'CLOSED'))
    .sort((a, b) => a.entryAt!.getTime() - b.entryAt!.getTime());
  const rows = entered.map((s): ReportRow => {
    const exit = exitPremium(s);
    const points = exit === undefined ? undefined : optionPoints(s, exit);
    const lotSize = s.lotSize ?? DEFAULT_LOT_SIZE[s.underlying];
    // Whole points, like the POINTS column.
    const { high: best, highPoints } = alertHigh(s);
    return {
      time: istTime(s.entryAt),
      code: tag(s),
      contract: contract(s),
      entry: s.premiumEntry === undefined ? undefined : Math.round(s.premiumEntry),
      exit: exit === undefined ? undefined : Math.round(exit),
      result: s.status === 'OPEN' ? 'Open' : `${EXIT_SHORT[s.exitReason ?? ''] ?? s.exitReason ?? ''}${s.target1Done ? ' (TP1 ✓)' : ''}`,
      points,
      lotSize,
      rupees: points !== undefined && lotSize ? points * lotSize : undefined,
      high: best === undefined ? undefined : Math.round(best),
      highPoints,
      highRupees: highPoints !== undefined && lotSize ? highPoints * lotSize : undefined,
    };
  });
  const withHigh = rows.filter((row) => row.highRupees !== undefined);
  const priced = rows.filter((row) => row.points !== undefined);
  return {
    day,
    rows,
    cancelled: signals.filter((s) => s.status === 'CANCELLED').length,
    trades: rows.length,
    wins: priced.filter((row) => row.points! > 0).length,
    points: priced.reduce((sum, row) => sum + row.points!, 0),
    rupees: priced.reduce((sum, row) => sum + (row.rupees ?? 0), 0),
    highRupees: withHigh.length ? withHigh.reduce((sum, row) => sum + row.highRupees!, 0) : undefined,
    unpriced: rows.length - priced.length,
  };
}

const GREEN = '#34d399';
const RED = '#f87171';
const GOLD = '#f5c451';
const FONT = 'Segoe UI, DejaVu Sans, Noto Sans, Arial, sans-serif';
const inr = (value: number) => `${value < 0 ? '−' : value > 0 ? '+' : ''}₹${Math.abs(Math.round(value)).toLocaleString('en-IN')}`;
const pts = (value: number) => `${value < 0 ? '−' : value > 0 ? '+' : ''}${Math.abs(Math.round(value * 100) / 100)}`;
const toneOf = (value?: number) => (value === undefined || value === 0 ? '#cbd5e1' : value > 0 ? GREEN : RED);

/** Other words for the same card, e.g. the India Fusion AI paper trades. */
export interface ReportWords {
  heading: string;
  title: string;
  moneyNote: string;
}
const ALERT_WORDS: ReportWords = {
  heading: 'INDIA INDEX OPTIONS', title: 'Daily Alerts Report', moneyNote: 'P&L for 1 lot = option points × lot size',
};

/** The report as an SVG card (dark, like the Telegram alerts). */
export function reportSvg(report: DailyReport, groupName = '', words: ReportWords = ALERT_WORDS): string {
  const W = 1520;
  const pad = 48;
  const rowH = 58;
  const tableTop = 330;
  const rowsH = Math.max(1, report.rows.length) * rowH;
  const footTop = tableTop + 52 + rowsH + 28;
  const H = footTop + 170;
  const rate = report.trades - report.unpriced > 0 ? Math.round((report.wins / (report.trades - report.unpriced)) * 100) : 0;
  const text = (x: number, y: number, value: string, size: number, fill: string, weight = 400, anchor = 'start') =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeHtml(value)}</text>`;

  const tiles = [
    { label: 'TOTAL P&L · 1 LOT', value: inr(report.rupees), color: toneOf(report.rupees) },
    { label: 'HIGH P&L · 1 LOT', value: report.highRupees === undefined ? '—' : inr(report.highRupees), color: toneOf(report.highRupees) },
    { label: 'OPTION POINTS', value: pts(report.points), color: toneOf(report.points) },
    { label: 'TRADES', value: String(report.trades), color: '#e2e8f0' },
    { label: 'WIN RATE', value: `${rate}%`, color: rate >= 50 ? GREEN : report.trades ? RED : '#e2e8f0' },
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
    { label: 'STRATEGY', x: pad + 135, anchor: 'start' },
    { label: 'OPTION', x: pad + 235, anchor: 'start' },
    { label: 'LOT', x: pad + 470, anchor: 'start' },
    { label: 'ENTRY', x: pad + 680, anchor: 'end' },
    { label: 'EXIT', x: pad + 770, anchor: 'end' },
    { label: 'RESULT', x: pad + 795, anchor: 'start' },
    { label: 'POINTS', x: pad + 990, anchor: 'end' },
    { label: 'P&L', x: pad + 1110, anchor: 'end' },
    { label: 'HIGH', x: pad + 1270, anchor: 'end' },
    { label: 'HIGH P&L', x: W - pad - 20, anchor: 'end' },
  ];
  const head = `<rect x="${pad}" y="${tableTop}" width="${W - pad * 2}" height="44" rx="10" fill="#16233a"/>
    ${cols.map((c) => text(c.x, tableTop + 29, c.label, 15, '#8aa0bd', 700, c.anchor)).join('')}`;
  const body = report.rows.length
    ? report.rows.map((row, i) => {
      const y = tableTop + 52 + i * rowH;
      const mid = y + rowH / 2 + 7;
      const resultColor = row.result.startsWith('TP2') ? GREEN : row.result.startsWith('SL') && !row.result.includes('cost') ? RED : '#cbd5e1';
      return `${i % 2 === 0 ? `<rect x="${pad}" y="${y}" width="${W - pad * 2}" height="${rowH}" rx="8" fill="#0f1a2b"/>` : ''}
        ${text(cols[0].x, mid, row.time, 19, '#cbd5e1')}
        ${text(cols[1].x, mid, row.code, 19, GOLD, 700)}
        ${text(cols[2].x, mid, row.contract, 19, '#f1f5f9', 600)}
        ${text(cols[3].x, mid, row.lotSize ? `1 lot · ${row.lotSize} qty` : '1 lot', 17, '#cbd5e1')}
        ${text(cols[4].x, mid, row.entry === undefined ? '—' : `₹${row.entry}`, 19, '#cbd5e1', 400, 'end')}
        ${text(cols[5].x, mid, row.exit === undefined ? '—' : `₹${row.exit}`, 19, '#cbd5e1', 400, 'end')}
        ${text(cols[6].x, mid, row.result, 19, resultColor, 600)}
        ${text(cols[7].x, mid, row.points === undefined ? '—' : pts(row.points), 19, toneOf(row.points), 700, 'end')}
        ${text(cols[8].x, mid, row.rupees === undefined ? '—' : inr(row.rupees), 19, toneOf(row.rupees), 700, 'end')}
        ${text(cols[9].x, mid, row.high === undefined ? '—' : `₹${row.high} · ${pts(row.highPoints!)}`, 19, toneOf(row.highPoints), 600, 'end')}
        ${text(cols[10].x, mid, row.highRupees === undefined ? '—' : inr(row.highRupees), 19, toneOf(row.highRupees), 700, 'end')}`;
    }).join('\n')
    : text(W / 2, tableTop + 52 + 36, 'No trade was entered on this day.', 19, '#8aa0bd', 400, 'middle');

  const notes = [
    report.cancelled ? `${report.cancelled} setup${report.cancelled === 1 ? '' : 's'} cancelled before the entry` : '',
    report.unpriced ? `${report.unpriced} without an option price (not in the totals)` : '',
    words.moneyNote,
    'HIGH = best option price after the entry, before the exit',
  ].filter(Boolean).join('   ·   ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b1424"/><stop offset="1" stop-color="#070d18"/></linearGradient>
    <linearGradient id="band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f5c451"/><stop offset="1" stop-color="#e0902a"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect x="0" y="0" width="${W}" height="8" fill="url(#band)"/>
  ${text(pad, 78, words.heading, 20, GOLD, 700)}
  ${text(pad, 126, words.title, 40, '#f8fafc', 700)}
  ${text(W - pad, 78, dayTitle(report.day), 22, '#e2e8f0', 600, 'end')}
  ${groupName ? text(W - pad, 112, groupName, 18, '#8aa0bd', 400, 'end') : ''}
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

/** The report as a PNG. */
export async function reportPng(report: DailyReport, groupName = '', words?: ReportWords): Promise<Buffer> {
  return sharp(Buffer.from(reportSvg(report, groupName, words))).png().toBuffer();
}
