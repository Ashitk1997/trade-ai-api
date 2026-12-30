import sharp from 'sharp';
import { formatPriceString } from '../../candlestick-strategies/core/pip-calculation.util';
import { escapeHtml } from '../../india/alerts/alert-messages';
import { dayTitle } from '../../india/alerts/alert-report';
import { pointsToUsd } from '../../strategies/points-to-usd.util';
import { exitForReport } from './alert-outcome.util';
import type { AlertEvent } from './schemas/alert-event.schema';

/** P&L is always shown for this size, whatever anyone trades. */
export const REPORT_LOTS = 0.01;
/** Telegram takes no picture higher than about 10,000 pixels; the totals still count every alert. */
const MAX_ROWS = 100;

export interface AgentReportRow {
  time: string;
  timeframe: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: string;
  exit?: string;
  result: string;
  /** Price move in the direction of the alert; undefined while no target or stop was reached. */
  points?: number;
  /** For REPORT_LOTS; undefined when the symbol's lot is not known. */
  usd?: number;
}

export interface AgentReport {
  day: string;
  rows: AgentReportRow[];
  trades: number;
  wins: number;
  /** Alerts without a target or a stop reached: not in the totals. */
  open: number;
  usd: number;
  symbols: Array<{ symbol: string; usd: number }>;
}

const hundredth = (value: number) => Math.round(value * 100) / 100;
const istTime = (at: Date) => new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true,
}).format(at).toUpperCase();

function resultOf(alert: AlertEvent): string {
  const best = alert.telegramTp3At ? 'TP3' : alert.telegramTp2At ? 'TP2' : alert.telegramTp1At ? 'TP1' : '';
  if (alert.telegramSlAt && alert.slTrail && best) return best === 'TP1' ? 'SL at entry' : `SL at entry (${best} ✓)`;
  if (alert.telegramSlAt) return best ? `SL (${best} ✓)` : 'SL';
  return best || 'Open';
}

/** The alerts of one report, oldest first. Results are the ones the TP / SL replies told. */
export function buildAgentReport(day: string, alerts: AlertEvent[]): AgentReport {
  const symbols = new Map<string, number>();
  const rows = alerts.map((alert): AgentReportRow => {
    const entry = alert.signalEntry ?? alert.entry;
    const exit = exitForReport(alert);
    const side = alert.decision === 'SELL' ? 'SELL' : 'BUY';
    const move = entry === undefined || exit === undefined ? undefined : (exit - entry) * (side === 'BUY' ? 1 : -1);
    const usd = move === undefined ? undefined : pointsToUsd(alert.symbol, move, REPORT_LOTS, exit!);
    if (usd !== undefined) symbols.set(alert.symbol, (symbols.get(alert.symbol) ?? 0) + usd);
    return {
      time: istTime(new Date(alert.telegramSentAt!)),
      timeframe: alert.timeframe,
      symbol: alert.symbol,
      side,
      entry: entry === undefined ? '—' : formatPriceString(alert.symbol, entry),
      exit: exit === undefined ? undefined : formatPriceString(alert.symbol, exit),
      result: resultOf(alert),
      points: move,
      usd,
    };
  });
  const closed = rows.filter((row) => row.points !== undefined);
  return {
    day,
    rows,
    trades: rows.length,
    wins: closed.filter((row) => row.points! > 0).length,
    open: rows.length - closed.length,
    usd: hundredth(closed.reduce((sum, row) => sum + (row.usd ?? 0), 0)),
    symbols: [...symbols].map(([symbol, usd]) => ({ symbol, usd: hundredth(usd) })),
  };
}

const GREEN = '#34d399';
const RED = '#f87171';
const GOLD = '#f5c451';
const FONT = 'Segoe UI, DejaVu Sans, Noto Sans, Arial, sans-serif';
const sign = (value: number) => (value < 0 ? '−' : value > 0 ? '+' : '');
const points = (value: number) => `${sign(value)}${Math.abs(hundredth(value))}`;
export const dollars = (value: number) => `${sign(value)}$${Math.abs(value).toFixed(2)}`;
const toneOf = (value?: number) => (value === undefined || value === 0 ? '#cbd5e1' : value > 0 ? GREEN : RED);

/** The report as an SVG card (dark, like the India alerts report). */
export function agentReportSvg(report: AgentReport): string {
  const W = 1360;
  const pad = 48;
  const rowH = 58;
  const tableTop = 330;
  const shown = report.rows.slice(-MAX_ROWS);
  const footTop = tableTop + 52 + Math.max(1, shown.length) * rowH + 28;
  const H = footTop + 200;
  const closed = report.trades - report.open;
  const rate = closed > 0 ? Math.round((report.wins / closed) * 100) : 0;
  const text = (x: number, y: number, value: string, size: number, fill: string, weight = 400, anchor = 'start') =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeHtml(value)}</text>`;

  const tiles = [
    { label: `TOTAL P&L · ${REPORT_LOTS} LOT`, value: dollars(report.usd), color: toneOf(report.usd) },
    { label: 'ALERTS', value: String(report.trades), color: '#e2e8f0' },
    { label: 'WINS', value: `${report.wins} / ${closed}`, color: '#e2e8f0' },
    { label: 'WIN RATE', value: closed ? `${rate}%` : '—', color: !closed ? '#e2e8f0' : rate >= 50 ? GREEN : RED },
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
    { label: 'TF', x: pad + 160, anchor: 'start' },
    { label: 'TRADE', x: pad + 250, anchor: 'start' },
    { label: 'ENTRY', x: pad + 580, anchor: 'end' },
    { label: 'EXIT', x: pad + 730, anchor: 'end' },
    { label: 'RESULT', x: pad + 770, anchor: 'start' },
    { label: 'POINTS', x: pad + 1080, anchor: 'end' },
    { label: 'P&L', x: W - pad - 20, anchor: 'end' },
  ];
  const head = `<rect x="${pad}" y="${tableTop}" width="${W - pad * 2}" height="44" rx="10" fill="#16233a"/>
    ${cols.map((c) => text(c.x, tableTop + 29, c.label, 15, '#8aa0bd', 700, c.anchor)).join('')}`;
  const body = shown.length
    ? shown.map((row, i) => {
      const y = tableTop + 52 + i * rowH;
      const mid = y + rowH / 2 + 7;
      const resultColor = row.result.startsWith('TP') ? GREEN : row.result.startsWith('SL') ? RED : '#cbd5e1';
      return `${i % 2 === 0 ? `<rect x="${pad}" y="${y}" width="${W - pad * 2}" height="${rowH}" rx="8" fill="#0f1a2b"/>` : ''}
        ${text(cols[0].x, mid, row.time, 19, '#cbd5e1')}
        ${text(cols[1].x, mid, row.timeframe, 19, GOLD, 700)}
        ${text(cols[2].x, mid, `${row.symbol} ${row.side}`, 19, row.side === 'BUY' ? GREEN : RED, 600)}
        ${text(cols[3].x, mid, row.entry, 19, '#cbd5e1', 400, 'end')}
        ${text(cols[4].x, mid, row.exit ?? '—', 19, '#cbd5e1', 400, 'end')}
        ${text(cols[5].x, mid, row.result, 19, resultColor, 600)}
        ${text(cols[6].x, mid, row.points === undefined ? '—' : points(row.points), 19, toneOf(row.points), 700, 'end')}
        ${text(cols[7].x, mid, row.usd === undefined ? '—' : dollars(row.usd), 19, toneOf(row.usd), 700, 'end')}`;
    }).join('\n')
    : text(W / 2, tableTop + 52 + 36, 'No alert was sent on this day.', 19, '#8aa0bd', 400, 'middle');

  const hidden = report.rows.length - shown.length;
  const notes = [
    report.open ? `${report.open} still open (not in the totals)` : '',
    hidden ? `${hidden} older not listed (in the totals)` : '',
    'TP1 / TP2 = best target reached so far',
    `P&L for ${REPORT_LOTS} lot, before spread and costs`,
  ].filter(Boolean).join('   ·   ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b1424"/><stop offset="1" stop-color="#070d18"/></linearGradient>
    <linearGradient id="band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#a78bfa"/><stop offset="1" stop-color="#38bdf8"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect x="0" y="0" width="${W}" height="8" fill="url(#band)"/>
  ${text(pad, 78, 'FUSION AI AGENT', 20, GOLD, 700)}
  ${text(pad, 126, 'Daily Alerts Report', 40, '#f8fafc', 700)}
  ${text(W - pad, 78, dayTitle(report.day), 22, '#e2e8f0', 600, 'end')}
  ${tileSvg}
  ${head}
  ${body}
  ${text(pad, footTop, report.symbols.map(({ symbol, usd }) => `${symbol} ${dollars(usd)}`).join('   ·   '), 18, '#e2e8f0', 600)}
  ${text(pad, footTop + 30, notes, 16, '#8aa0bd')}
  <line x1="${pad}" y1="${footTop + 56}" x2="${W - pad}" y2="${footTop + 56}" stroke="#22324a"/>
  ${text(pad, footTop + 90, 'DISCLAIMER', 15, GOLD, 700)}
  ${text(pad, footTop + 118, 'Not SEBI registered. Educational only — not investment advice. Trading involves risk. No guaranteed profits.', 15, '#8aa0bd')}
  ${text(pad, footTop + 142, 'Trade at your own risk. We are not responsible for losses. No refund policy. Past results do not promise future results.', 15, '#8aa0bd')}
</svg>`;
}

export async function agentReportPng(report: AgentReport): Promise<Buffer> {
  return sharp(Buffer.from(agentReportSvg(report))).png().toBuffer();
}
