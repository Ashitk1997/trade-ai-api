import sharp from 'sharp';
import { escapeHtml } from '../alerts/alert-messages';
import type { closedView } from './positions';

/** One closed trade of the positions history, with the IST day it closed on. */
export type HistoryRow = ReturnType<typeof closedView> & { tradingDay: string };

export type ReportFilters = { mode?: string; underlying?: string; strategyId?: string; strategyName?: string; result?: string };

/** `profitFactor`: net won ÷ net lost; null when nothing was lost. `returnPct`: net per 100 rupees of premium paid. */
type Group = { id: string; name: string; trades: number; wins: number; winRate: number; pnl: number; netPnl: number; profitFactor: number | null; returnPct: number | null };
type TradeRef = { id: string; contract: string; strategyName: string; tradingDay: string; netPnl: number };

/** What the page shows above the trades, and what the PDF, CSV and Telegram caption are made of. */
export type HistoryInsights = {
  losses: number;
  avgWin: number;
  avgLoss: number;
  /** Net won ÷ net lost; null when nothing was lost. */
  profitFactor: number | null;
  /** Largest fall of the running net P&L, in rupees (0 or more). */
  maxDrawdown: number;
  expectancy: number;
  capital: number;
  /** HIGH over the trades that have one (newer trades): rupees if each had been held to its best price. */
  high: { trades: number; points: number; pnl: number; missed: number };
  best?: TradeRef;
  worst?: TradeRef;
  byStrategy: Group[];
  byIndex: Group[];
  /** Oldest day first, with the running net. */
  daily: Array<{ day: string; trades: number; netPnl: number; cumulative: number }>;
  /** By the IST hour a trade was opened in, earliest first. */
  byHour: Array<{ hour: number; trades: number; wins: number; netPnl: number }>;
  exits: Array<{ reason: string; label: string; count: number; netPnl: number }>;
};

export type PositionReport = {
  from: string;
  to: string;
  filters: ReportFilters;
  rows: HistoryRow[];
  summary: { trades: number; wins: number; winRate: number; pnl: number; charges: number; netPnl: number };
  insights: HistoryInsights;
  generatedAt: Date;
};

export const EXIT_LABEL: Record<string, string> = {
  TARGET: 'Target', TARGET_1: 'TP1', CONVERSION: 'Conversion line', BASE: 'Base line', CLOUD: 'Cloud exit', STOP_LOSS: 'Stop loss', BREAKEVEN: 'Cost (SL at entry)', TRAILING_STOP: 'Trailing stop',
  SQUARE_OFF: '3:15 square-off', LATE_SQUARE_OFF: 'Late square-off', MANUAL: 'Closed by you', DAILY_LOSS_LIMIT: 'Daily loss limit',
  BROKER_STOP: 'Broker stop', SESSION_END: 'Session end', STOPPED: 'Strategy stopped', PLAN_ENDED: 'Plan ended',
  EXPIRED_NO_PRICE: 'Expired without a price',
};

const round2 = (value: number) => Math.round(value * 100) / 100;
const netOf = (row: HistoryRow) => row.netPnl ?? row.pnl ?? 0;

function groups(rows: HistoryRow[], key: (row: HistoryRow) => string, name: (row: HistoryRow) => string): Group[] {
  const map = new Map<string, Group & { won: number; lost: number; paid: number; paidNet: number }>();
  for (const row of rows) {
    const id = key(row);
    const group = map.get(id) ?? { id, name: name(row), trades: 0, wins: 0, winRate: 0, pnl: 0, netPnl: 0, profitFactor: null, returnPct: null, won: 0, lost: 0, paid: 0, paidNet: 0 };
    group.trades += 1;
    if ((row.pnl ?? 0) > 0) group.wins += 1;
    group.pnl = round2(group.pnl + (row.pnl ?? 0));
    group.netPnl = round2(group.netPnl + netOf(row));
    group.won += Math.max(0, netOf(row));
    group.lost += Math.max(0, -netOf(row));
    if (row.capital) {
      group.paid += row.capital;
      group.paidNet += netOf(row);
    }
    map.set(id, group);
  }
  return [...map.values()]
    .map(({ won, lost, paid, paidNet, ...group }) => ({
      ...group,
      winRate: Math.round((group.wins / group.trades) * 100),
      profitFactor: lost > 0 ? round2(won / lost) : null,
      returnPct: paid > 0 ? round2((paidNet / paid) * 100) : null,
    }))
    .sort((a, b) => b.netPnl - a.netPnl);
}

const ref = (row: HistoryRow): TradeRef => ({
  id: row.id, contract: row.contract, strategyName: row.strategyName, tradingDay: row.tradingDay, netPnl: round2(netOf(row)),
});

/** `rows` newest first, as the history gives them. Wins and losses go by the P&L before charges, like the summary. */
export function historyInsights(rows: HistoryRow[]): HistoryInsights {
  const wins = rows.filter((row) => (row.pnl ?? 0) > 0);
  const losses = rows.filter((row) => (row.pnl ?? 0) < 0);
  const won = wins.reduce((sum, row) => sum + netOf(row), 0);
  const lostNet = rows.filter((row) => netOf(row) < 0).reduce((sum, row) => sum + netOf(row), 0);
  const wonNet = rows.filter((row) => netOf(row) > 0).reduce((sum, row) => sum + netOf(row), 0);
  const lost = losses.reduce((sum, row) => sum + netOf(row), 0);
  const total = rows.reduce((sum, row) => sum + netOf(row), 0);

  const oldestFirst = [...rows].reverse();
  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const row of oldestFirst) {
    running += netOf(row);
    peak = Math.max(peak, running);
    maxDrawdown = Math.max(maxDrawdown, peak - running);
  }

  const dayMap = new Map<string, { trades: number; netPnl: number }>();
  for (const row of oldestFirst) {
    const day = dayMap.get(row.tradingDay) ?? { trades: 0, netPnl: 0 };
    day.trades += 1;
    day.netPnl += netOf(row);
    dayMap.set(row.tradingDay, day);
  }
  let cumulative = 0;
  const daily = [...dayMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, value]) => {
    cumulative += value.netPnl;
    return { day, trades: value.trades, netPnl: round2(value.netPnl), cumulative: round2(cumulative) };
  });

  const exitMap = new Map<string, { count: number; netPnl: number }>();
  const hourMap = new Map<number, { trades: number; wins: number; netPnl: number }>();
  for (const row of rows) {
    const exit = exitMap.get(row.exitReason ?? 'UNKNOWN') ?? { count: 0, netPnl: 0 };
    exitMap.set(row.exitReason ?? 'UNKNOWN', { count: exit.count + 1, netPnl: exit.netPnl + netOf(row) });
    if (!row.entryAt) continue;
    const hour = Number(istClockText(row.entryAt).slice(0, 2));
    const sum = hourMap.get(hour) ?? { trades: 0, wins: 0, netPnl: 0 };
    hourMap.set(hour, { trades: sum.trades + 1, wins: sum.wins + ((row.pnl ?? 0) > 0 ? 1 : 0), netPnl: sum.netPnl + netOf(row) });
  }

  const byNet = [...rows].sort((a, b) => netOf(b) - netOf(a));
  return {
    losses: losses.length,
    avgWin: wins.length ? round2(won / wins.length) : 0,
    avgLoss: losses.length ? round2(lost / losses.length) : 0,
    profitFactor: lostNet < 0 ? round2(wonNet / Math.abs(lostNet)) : null,
    maxDrawdown: round2(maxDrawdown),
    expectancy: rows.length ? round2(total / rows.length) : 0,
    capital: round2(rows.reduce((sum, row) => sum + (row.capital ?? 0), 0)),
    high: highTotals(rows),
    best: byNet.length && netOf(byNet[0]) > 0 ? ref(byNet[0]) : undefined,
    worst: byNet.length && netOf(byNet[byNet.length - 1]) < 0 ? ref(byNet[byNet.length - 1]) : undefined,
    byStrategy: groups(rows, (row) => row.strategyId, (row) => row.strategyName),
    byIndex: groups(rows, (row) => row.underlying, (row) => row.underlying),
    daily,
    byHour: [...hourMap.entries()].sort(([a], [b]) => a - b).map(([hour, sum]) => ({ hour, ...sum, netPnl: round2(sum.netPnl) })),
    exits: [...exitMap.entries()]
      .map(([reason, { count, netPnl }]) => ({ reason, label: EXIT_LABEL[reason] ?? reason, count, netPnl: round2(netPnl) }))
      .sort((a, b) => b.count - a.count),
  };
}

/** HIGH totals; `missed` = HIGH P&L − the P&L made, on the same trades. */
function highTotals(rows: HistoryRow[]) {
  const withHigh = rows.filter((row) => row.highPnl !== undefined);
  const pnl = withHigh.reduce((sum, row) => sum + row.highPnl!, 0);
  return {
    trades: withHigh.length,
    points: round2(withHigh.reduce((sum, row) => sum + (row.highPoints ?? 0), 0)),
    pnl: round2(pnl),
    missed: round2(pnl - withHigh.reduce((sum, row) => sum + (row.pnl ?? 0), 0)),
  };
}

export function historySummary(rows: HistoryRow[]) {
  const pnl = round2(rows.reduce((sum, row) => sum + (row.pnl ?? 0), 0));
  const charges = round2(rows.reduce((sum, row) => sum + (row.charges ?? 0), 0));
  const wins = rows.filter((row) => (row.pnl ?? 0) > 0).length;
  return { trades: rows.length, wins, winRate: rows.length ? Math.round((wins / rows.length) * 100) : 0, pnl, charges, netPnl: round2(pnl - charges) };
}

export function buildPositionReport(input: { from: string; to: string; filters: ReportFilters; rows: HistoryRow[]; now?: Date }): PositionReport {
  return {
    from: input.from,
    to: input.to,
    filters: input.filters,
    rows: input.rows,
    summary: historySummary(input.rows),
    insights: historyInsights(input.rows),
    generatedAt: input.now ?? new Date(),
  };
}

// ── Text helpers ──────────────────────────────────────────────────────────────────────────────

const istClockText = (at?: Date | string) => (at ? new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(at)) : '');
const dayText = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
  timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric',
});
const dayShort = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short' });
const dayLong = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
  timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
});
const inr = (value: number, sign = true) => {
  const text = `₹${Math.abs(round2(value)).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  if (!sign) return value < 0 ? `−${text}` : text;
  return `${value < 0 ? '−' : value > 0 ? '+' : ''}${text}`;
};
const num = (value?: number) => (value === undefined ? '—' : value.toLocaleString('en-IN', { maximumFractionDigits: 2 }));

export function periodText(report: Pick<PositionReport, 'from' | 'to'>): string {
  return report.from === report.to ? dayText(report.from) : `${dayText(report.from)} – ${dayText(report.to)}`;
}

export function filtersText(filters: ReportFilters): string {
  return [
    filters.mode && filters.mode !== 'ALL' ? (filters.mode === 'LIVE' ? 'Live only' : 'Paper only') : 'Paper + live',
    filters.underlying || 'All indices',
    filters.strategyId ? (filters.strategyName ?? filters.strategyId) : 'All strategies',
    filters.result === 'PROFIT' ? 'Profit only' : filters.result === 'LOSS' ? 'Loss only' : 'Profit & loss',
  ].join(' · ');
}

export function reportFilename(report: Pick<PositionReport, 'from' | 'to'>, extension: 'pdf' | 'csv' | 'png'): string {
  return `india-positions-${report.from}${report.from === report.to ? '' : `_to_${report.to}`}.${extension}`;
}

// ── CSV ───────────────────────────────────────────────────────────────────────────────────────

const csvCell = (value: unknown) => {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Every trade, one row each, for Excel (UTF-8 with a BOM, so ₹-free numbers and names open correctly). */
export function positionsCsv(report: PositionReport): string {
  const head = [
    'Date', 'Entry time (IST)', 'Exit time (IST)', 'Mode', 'Index', 'Contract', 'Strategy', 'Timeframe (min)', 'Lots', 'Quantity',
    'Buy price', 'Sell price', 'TP1 / parts price', 'Points', 'Capital', 'P&L', 'Charges', 'Net P&L', 'Exit', 'High price', 'High points', 'High P&L',
  ];
  const lines = report.rows.map((row) => [
    row.tradingDay, istClockText(row.entryAt), istClockText(row.exitAt), row.mode, row.underlying, row.contract, row.strategyName,
    row.timeframe, row.lots, row.quantity, row.entryPrice, row.exitPrice, row.target1Done && row.target1Price !== undefined ? row.target1Price : row.partsPrice ?? '', row.points,
    row.capital, row.pnl, row.charges, row.netPnl, EXIT_LABEL[row.exitReason ?? ''] ?? row.exitReason ?? '',
    row.premiumHigh, row.highPoints, row.highPnl,
  ]);
  const s = report.summary;
  const total = ['TOTAL', '', '', '', '', `${s.trades} trades`, `Win rate ${s.winRate}%`, '', '', '', '', '', '', '', '', s.pnl, s.charges, s.netPnl, '', '',
    report.insights.high.trades ? report.insights.high.points : '', report.insights.high.trades ? report.insights.high.pnl : ''];
  return `\uFEFF${[head, ...lines, [], total].map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// ── PDF pages (SVG drawn by sharp, then put in a PDF as images) ─────────────────────────────────

const W = 1240;
const H = 1754;
const PAD = 64;
const SCALE = 1.25;
const GREEN = '#34d399';
const RED = '#f87171';
const GOLD = '#f5c451';
const MUTED = '#8ea3bf';
const STRONG = '#f1f5f9';
const CARD = '#111c2e';
const EDGE = '#22324a';
const FONT = 'Segoe UI, DejaVu Sans, Noto Sans, Arial, sans-serif';
/** A PDF of a whole year could be very long; the CSV always has every trade. */
export const PDF_MAX_TRADES = 600;
const ROWS_PAGE = 34;

const tone = (value?: number) => (value === undefined || Math.abs(value) < 0.005 ? '#cbd5e1' : value > 0 ? GREEN : RED);
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const t = (x: number, y: number, value: string, size: number, fill: string, weight = 400, anchor = 'start', extra = '') =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" ${extra}>${escapeHtml(value)}</text>`;

function frame(body: string, page: number, pages: number, report: PositionReport, height = H): string {
  const generated = report.generatedAt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const foot = height - 86;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W * SCALE}" height="${Math.round(height * SCALE)}" viewBox="0 0 ${W} ${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0c1628"/><stop offset="1" stop-color="#060b15"/></linearGradient>
    <linearGradient id="band" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f5c451"/><stop offset=".55" stop-color="#e0902a"/><stop offset="1" stop-color="#34d399"/></linearGradient>
    <radialGradient id="glowUp" cx=".15" cy=".2" r=".9"><stop offset="0" stop-color="#34d399" stop-opacity=".28"/><stop offset="1" stop-color="#34d399" stop-opacity="0"/></radialGradient>
    <radialGradient id="glowDown" cx=".15" cy=".2" r=".9"><stop offset="0" stop-color="#f87171" stop-opacity=".26"/><stop offset="1" stop-color="#f87171" stop-opacity="0"/></radialGradient>
    <linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${GOLD}" stop-opacity=".35"/><stop offset="1" stop-color="${GOLD}" stop-opacity="0"/></linearGradient>
  </defs>
  <rect width="${W}" height="${height}" fill="url(#bg)"/>
  <rect width="${W}" height="10" fill="url(#band)"/>
  ${body}
  <line x1="${PAD}" y1="${foot}" x2="${W - PAD}" y2="${foot}" stroke="${EDGE}"/>
  ${t(PAD, foot + 30, `Generated ${generated} IST · P&L in rupees; net = after brokerage, taxes and charges (estimated for paper trades)`, 14, MUTED)}
  ${t(PAD, foot + 54, 'Educational only — not investment advice. Past results do not promise future results.', 14, '#64748b')}
  ${pages > 1 ? t(W - PAD, foot + 42, `Page ${page} of ${pages}`, 15, MUTED, 600, 'end') : ''}
</svg>`;
}

function header(report: PositionReport, title: string): string {
  return `${t(PAD, 82, 'TRADEAI PRO  ·  INDIA INDEX OPTIONS', 18, GOLD, 700, 'start', 'letter-spacing="2"')}
  ${t(PAD, 136, title, 44, STRONG, 700)}
  ${t(W - PAD, 82, periodText(report), 22, '#e2e8f0', 600, 'end')}
  ${t(W - PAD, 114, filtersText(report.filters), 16, MUTED, 400, 'end')}`;
}

function ring(cx: number, cy: number, r: number, rate: number): string {
  const c = 2 * Math.PI * r;
  const on = Math.max(0, Math.min(100, rate)) / 100 * c;
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1e2d45" stroke-width="16"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${rate >= 50 ? GREEN : RED}" stroke-width="16" stroke-linecap="round"
      stroke-dasharray="${on} ${c}" transform="rotate(-90 ${cx} ${cy})"/>
    ${t(cx, cy + 12, `${rate}%`, 36, STRONG, 700, 'middle')}
    ${t(cx, cy + 40, 'WIN RATE', 13, MUTED, 700, 'middle', 'letter-spacing="1.5"')}`;
}

function summaryPage(report: PositionReport): { svg: string; bottom: number } {
  const s = report.summary;
  const k = report.insights;
  const up = s.netPnl >= 0;
  let y = 180;
  // Hero: net P&L with a glow, and the win-rate ring.
  const hero = `<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="230" rx="26" fill="${CARD}" stroke="${up ? '#1f5f4a' : '#6b2b2b'}"/>
    <rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="230" rx="26" fill="url(#${up ? 'glowUp' : 'glowDown'})"/>
    ${t(PAD + 40, y + 58, 'NET P&L', 16, MUTED, 700, 'start', 'letter-spacing="2"')}
    ${t(PAD + 40, y + 134, inr(s.netPnl), 72, up ? GREEN : RED, 800)}
    ${t(PAD + 40, y + 184, `Gross ${inr(s.pnl)}   ·   Charges ${inr(-s.charges)}   ·   ${s.trades} trades`, 20, '#cbd5e1', 500)}
    ${ring(W - PAD - 130, y + 112, 74, s.winRate)}`;
  y += 262;

  const tiles = [
    { label: 'WINS / LOSSES', value: `${s.wins} / ${k.losses}`, color: STRONG },
    { label: 'PROFIT FACTOR', value: k.profitFactor === null ? (s.trades ? '∞' : '—') : String(k.profitFactor), color: k.profitFactor === null || k.profitFactor >= 1 ? GREEN : RED },
    { label: 'AVG WIN', value: k.avgWin ? inr(k.avgWin) : '—', color: GREEN },
    { label: 'AVG LOSS', value: k.avgLoss ? inr(k.avgLoss) : '—', color: RED },
    { label: 'BEST TRADE', value: k.best ? inr(k.best.netPnl) : '—', sub: k.best ? `${k.best.contract} · ${dayShort(k.best.tradingDay)}` : '', color: GREEN },
    { label: 'WORST TRADE', value: k.worst ? inr(k.worst.netPnl) : '—', sub: k.worst ? `${k.worst.contract} · ${dayShort(k.worst.tradingDay)}` : '', color: RED },
    { label: 'MAX DRAWDOWN', value: k.maxDrawdown ? inr(-k.maxDrawdown) : '—', color: k.maxDrawdown ? RED : STRONG },
    { label: 'AVG PER TRADE', value: s.trades ? inr(k.expectancy) : '—', color: tone(k.expectancy) },
    { label: 'HIGH P&L', value: k.high.trades ? inr(k.high.pnl) : '—', sub: k.high.trades ? 'if held to the best price' : '', color: tone(k.high.pnl) },
    { label: 'HIGH POINTS', value: k.high.trades ? `${k.high.points > 0 ? '+' : ''}${round2(k.high.points)}` : '—', sub: k.high.trades ? `${k.high.trades} trades` : '', color: GOLD },
    { label: 'MISSED PROFIT', value: k.high.trades ? inr(k.high.missed, false) : '—', sub: k.high.trades ? 'HIGH P&L − P&L' : '', color: GOLD },
    { label: 'CAPITAL USED', value: k.capital ? inr(k.capital, false) : '—', sub: 'sum of entries', color: STRONG },
  ];
  const cols = 4;
  const gap = 18;
  const tileW = (W - PAD * 2 - gap * (cols - 1)) / cols;
  const tileH = 124;
  const tileSvg = tiles.map((tile, i) => {
    const x = PAD + (i % cols) * (tileW + gap);
    const ty = y + Math.floor(i / cols) * (tileH + gap);
    return `<rect x="${x}" y="${ty}" width="${tileW}" height="${tileH}" rx="18" fill="${CARD}" stroke="${EDGE}"/>
      ${t(x + 22, ty + 38, tile.label, 13, MUTED, 700, 'start', 'letter-spacing="1.2"')}
      ${t(x + 22, ty + 84, tile.value, 32, tile.color, 700)}
      ${tile.sub ? t(x + 22, ty + 110, cut(tile.sub, 30), 13, MUTED) : ''}`;
  }).join('');
  y += tileH * 3 + gap * 2 + 36;

  // Daily net P&L bars with the running net as a line.
  const chartH = 300;
  const chart = dailyChart(k.daily, PAD, y, W - PAD * 2, chartH);
  y += chartH + 36;

  // Strategy and index breakdown, side by side.
  const leftW = (W - PAD * 2 - 24) * 0.64;
  const left = breakdown('BY STRATEGY', k.byStrategy, PAD, y, leftW, 5);
  const right = breakdown('BY INDEX', k.byIndex, PAD + leftW + 24, y, W - PAD * 2 - 24 - leftW, 5);
  const tall = 70 + Math.max(1, Math.min(5, k.byStrategy.length), Math.min(5, k.byIndex.length)) * 58 + 10;
  return { svg: `${header(report, 'Closed Positions Report')}${hero}${tileSvg}${chart}${left}${right}`, bottom: y + tall };
}

function dailyChart(daily: HistoryInsights['daily'], x: number, y: number, w: number, h: number): string {
  const box = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="${CARD}" stroke="${EDGE}"/>
    ${t(x + 28, y + 42, daily.length > 1 ? 'DAILY NET P&L' : 'NET P&L', 14, MUTED, 700, 'start', 'letter-spacing="1.5"')}
    ${t(x + w - 28, y + 42, '■ Day net   ━ Running total', 13, MUTED, 500, 'end')}`;
  if (!daily.length) return `${box}${t(x + w / 2, y + h / 2 + 8, 'No closed trade for these filters.', 18, MUTED, 400, 'middle')}`;
  const left = x + 96;
  const right = x + w - 28;
  const top = y + 70;
  const bottom = y + h - 46;
  const values = [...daily.map((d) => d.netPnl), ...daily.map((d) => d.cumulative), 0];
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const yOf = (value: number) => bottom - ((value - min) / span) * (bottom - top);
  const zero = yOf(0);
  const step = (right - left) / daily.length;
  const barW = Math.max(2, Math.min(46, step * 0.62));
  const grid = [max, (max + min) / 2, min].map((value) => `<line x1="${left}" y1="${yOf(value)}" x2="${right}" y2="${yOf(value)}" stroke="#1b2a40" stroke-dasharray="4 6"/>
      ${t(left - 12, yOf(value) + 5, compact(value), 13, MUTED, 500, 'end')}`).join('');
  const bars = daily.map((d, i) => {
    const cx = left + step * i + step / 2;
    const top2 = Math.min(zero, yOf(d.netPnl));
    const height = Math.max(1.5, Math.abs(yOf(d.netPnl) - zero));
    return `<rect x="${cx - barW / 2}" y="${top2}" width="${barW}" height="${height}" rx="${Math.min(5, barW / 3)}" fill="${d.netPnl >= 0 ? GREEN : RED}" fill-opacity=".9"/>`;
  }).join('');
  const points = daily.map((d, i) => `${left + step * i + step / 2},${yOf(d.cumulative)}`);
  const area = `<polygon points="${left + step / 2},${zero} ${points.join(' ')} ${left + step * (daily.length - 1) + step / 2},${zero}" fill="url(#area)"/>`;
  const line = `<polyline points="${points.join(' ')}" fill="none" stroke="${GOLD}" stroke-width="3" stroke-linejoin="round"/>`;
  const every = Math.max(1, Math.ceil(daily.length / 10));
  const labels = daily.map((d, i) => (i % every === 0 || i === daily.length - 1
    ? t(left + step * i + step / 2, bottom + 28, dayShort(d.day), 12, MUTED, 500, 'middle') : '')).join('');
  return `${box}${grid}<line x1="${left}" y1="${zero}" x2="${right}" y2="${zero}" stroke="#334766"/>${area}${bars}${line}${labels}`;
}

const compact = (value: number) => {
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (abs >= 100_000) return `${sign}₹${round2(abs / 100_000)}L`;
  if (abs >= 1_000) return `${sign}₹${round2(abs / 1_000)}k`;
  return `${sign}₹${Math.round(abs)}`;
};

function breakdown(title: string, list: Group[], x: number, y: number, w: number, max: number): string {
  const rowH = 58;
  const shown = list.slice(0, max);
  const h = 70 + Math.max(1, shown.length) * rowH + 10;
  const best = Math.max(1, ...shown.map((g) => Math.abs(g.netPnl)));
  const rows = shown.map((g, i) => {
    const ry = y + 62 + i * rowH;
    const track = w - 56;
    return `${t(x + 28, ry + 20, cut(g.name, w > 500 ? 34 : 14), 17, STRONG, 600)}
      ${t(x + w - 28, ry + 20, inr(g.netPnl), 17, tone(g.netPnl), 700, 'end')}
      <rect x="${x + 28}" y="${ry + 30}" width="${track}" height="6" rx="3" fill="#1b2a40"/>
      <rect x="${x + 28}" y="${ry + 30}" width="${Math.max(3, (Math.abs(g.netPnl) / best) * track)}" height="6" rx="3" fill="${g.netPnl >= 0 ? GREEN : RED}"/>
      ${t(x + 28, ry + 52, `${g.trades} ${g.trades === 1 ? 'trade' : 'trades'} · ${g.winRate}% win`, 13, MUTED)}`;
  }).join('');
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="${CARD}" stroke="${EDGE}"/>
    ${t(x + 28, y + 42, title, 14, MUTED, 700, 'start', 'letter-spacing="1.5"')}
    ${shown.length ? rows : t(x + 28, y + 96, '—', 16, MUTED)}`;
}

type Line = { kind: 'day'; day: string; trades: number; netPnl: number; more?: boolean } | { kind: 'trade'; row: HistoryRow };

function tradeLines(rows: HistoryRow[]): Line[] {
  const lines: Line[] = [];
  let current = '';
  for (const row of rows) {
    if (row.tradingDay !== current) {
      current = row.tradingDay;
      const same = rows.filter((one) => one.tradingDay === current);
      lines.push({ kind: 'day', day: current, trades: same.length, netPnl: round2(same.reduce((sum, one) => sum + netOf(one), 0)) });
    }
    lines.push({ kind: 'trade', row });
  }
  return lines;
}

function tradesPage(report: PositionReport, lines: Line[]): string {
  const cols = [
    { label: 'TIME', x: PAD + 18, anchor: 'start' },
    { label: 'CONTRACT', x: PAD + 110, anchor: 'start' },
    { label: 'STRATEGY', x: PAD + 320, anchor: 'start' },
    { label: 'QTY', x: PAD + 560, anchor: 'end' },
    { label: 'BUY → SELL', x: PAD + 720, anchor: 'end' },
    { label: 'P&L', x: PAD + 860, anchor: 'end' },
    { label: 'HIGH', x: PAD + 985, anchor: 'end' },
    { label: 'NET', x: W - PAD - 18, anchor: 'end' },
  ];
  const top = 180;
  const rowH = 40;
  const head = `<rect x="${PAD}" y="${top}" width="${W - PAD * 2}" height="44" rx="12" fill="#16233a"/>
    ${cols.map((c) => t(c.x, top + 28, c.label, 13, MUTED, 700, c.anchor, 'letter-spacing="1"')).join('')}`;
  let y = top + 52;
  const body = lines.map((line) => {
    const ry = y;
    y += rowH;
    if (line.kind === 'day') {
      return `<rect x="${PAD}" y="${ry + 4}" width="${W - PAD * 2}" height="${rowH - 6}" rx="10" fill="#0e1a2c" stroke="#1d2d45"/>
        ${t(PAD + 18, ry + 28, `${dayLong(line.day)}${line.more ? '  (cont.)' : ''}`, 16, GOLD, 700)}
        ${t(W - PAD - 18, ry + 28, `${line.trades} ${line.trades === 1 ? 'trade' : 'trades'}  ·  Net ${inr(line.netPnl)}`, 15, tone(line.netPnl), 700, 'end')}`;
    }
    const row = line.row;
    const net = row.netPnl ?? row.pnl;
    const exit = EXIT_LABEL[row.exitReason ?? ''] ?? row.exitReason ?? '—';
    return `<rect x="${PAD}" y="${ry + 6}" width="4" height="${rowH - 10}" rx="2" fill="${tone(row.pnl)}"/>
      ${t(cols[0].x, ry + 22, istClockText(row.exitAt) || '—', 15, '#cbd5e1', 500)}
      ${t(cols[0].x, ry + 37, istClockText(row.entryAt) ? `in ${istClockText(row.entryAt)}` : '', 11, '#64748b')}
      ${t(cols[1].x, ry + 22, cut(row.contract, 22), 15, STRONG, 700)}
      ${t(cols[1].x, ry + 37, `${row.mode === 'LIVE' ? 'LIVE' : 'PAPER'} · ${cut(exit, 20)}`, 11, row.mode === 'LIVE' ? GOLD : '#64748b', 600)}
      ${t(cols[2].x, ry + 22, cut(row.strategyName, 22), 14, '#cbd5e1')}
      ${t(cols[2].x, ry + 37, `${row.timeframe}m${row.target1Done ? ` · TP1 ${row.target1Price === undefined ? '✓' : `₹${num(row.target1Price)}`}` : row.partsSold ? ` · ${row.lotsSold} lot${row.lotsSold === 1 ? '' : 's'} ₹${num(row.partsPrice)}` : ''}`, 11, '#64748b')}
      ${t(cols[3].x, ry + 22, `${row.lots} lot${row.lots === 1 ? '' : 's'}`, 14, '#cbd5e1', 400, 'end')}
      ${t(cols[3].x, ry + 37, `${row.quantity ?? '—'} qty`, 11, '#64748b', 400, 'end')}
      ${t(cols[4].x, ry + 22, `₹${num(row.entryPrice)} → ₹${num(row.exitPrice)}`, 14, '#cbd5e1', 400, 'end')}
      ${t(cols[4].x, ry + 37, row.points === undefined ? '' : `${row.points > 0 ? '+' : row.points < 0 ? '−' : ''}${Math.abs(row.points)} pts`, 11, tone(row.points), 600, 'end')}
      ${t(cols[5].x, ry + 22, row.pnl === undefined ? '—' : inr(row.pnl), 15, tone(row.pnl), 600, 'end')}
      ${t(cols[5].x, ry + 37, row.charges ? `chg ${inr(-row.charges)}` : '', 11, '#64748b', 400, 'end')}
      ${t(cols[6].x, ry + 22, row.premiumHigh === undefined ? '—' : `₹${num(row.premiumHigh)} · ${row.highPoints! > 0 ? '+' : ''}${row.highPoints}`, 13, GOLD, 600, 'end')}
      ${t(cols[6].x, ry + 37, row.highPnl === undefined ? '' : inr(row.highPnl), 11, tone(row.highPnl), 600, 'end')}
      ${t(cols[7].x, ry + 28, net === undefined ? '—' : inr(net), 17, tone(net), 800, 'end')}
      <line x1="${PAD + 12}" y1="${ry + rowH}" x2="${W - PAD - 12}" y2="${ry + rowH}" stroke="#15233a"/>`;
  }).join('');
  return `${header(report, 'Trades')}${head}${body}`;
}

/** The report's pages as SVG: the summary, then the trades (at most PDF_MAX_TRADES, newest first). */
export function reportPageSvgs(report: PositionReport): string[] {
  const shown = report.rows.slice(0, PDF_MAX_TRADES);
  const lines = tradeLines(shown);
  const chunks: Line[][] = [];
  // A day that goes on to the next page gets its header again there.
  let chunk: Line[] = [];
  let day: Extract<Line, { kind: 'day' }> | undefined;
  for (const line of lines) {
    if (chunk.length === ROWS_PAGE || (line.kind === 'day' && chunk.length === ROWS_PAGE - 1)) {
      chunks.push(chunk);
      chunk = line.kind === 'trade' && day ? [{ ...day, more: true }] : [];
    }
    if (line.kind === 'day') day = line;
    chunk.push(line);
  }
  if (chunk.length) chunks.push(chunk);
  const pages = 1 + chunks.length;
  const svgs = [frame(summaryPage(report).svg, 1, pages, report)];
  chunks.forEach((chunk, i) => {
    const more = i === chunks.length - 1 && report.rows.length > shown.length
      ? t(W / 2, H - 120, `Showing the newest ${PDF_MAX_TRADES} of ${report.rows.length} trades. The CSV has every trade.`, 16, GOLD, 600, 'middle')
      : '';
    svgs.push(frame(tradesPage(report, chunk) + more, i + 2, pages, report));
  });
  return svgs;
}

/** The first page (summary) as a PNG, for Telegram. */
export async function positionReportPng(report: PositionReport): Promise<Buffer> {
  const summary = summaryPage(report);
  const svg = frame(summary.svg, 1, 1, report, summary.bottom + 130);
  return sharp(Buffer.from(svg)).flatten({ background: '#060b15' }).png().toBuffer();
}

export async function positionReportPdf(report: PositionReport): Promise<Buffer> {
  const pages = await Promise.all(reportPageSvgs(report).map((svg) => sharp(Buffer.from(svg))
    .flatten({ background: '#060b15' })
    .jpeg({ quality: 84, chromaSubsampling: '4:4:4' })
    .toBuffer({ resolveWithObject: true })));
  return imagesPdf(pages.map((page) => ({ jpeg: page.data, width: page.info.width, height: page.info.height })), `India positions ${periodText(report)}`);
}

/** A PDF whose pages are JPEG images, A4 wide. Written by hand: no PDF library is needed for this. */
export function imagesPdf(pages: Array<{ jpeg: Buffer; width: number; height: number }>, title = 'Report'): Buffer {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: Buffer | string) => {
    const buffer = typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    chunks.push(buffer);
    length += buffer.length;
  };
  const object = (id: number, parts: Array<Buffer | string>) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    parts.forEach(push);
    push('\nendobj\n');
  };
  const pdfText = (value: string) => `(${value.replace(/[^\x20-\x7e]/g, '-').replace(/([\\()])/g, '\\$1')})`;
  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  const infoId = 3 + pages.length * 3;
  object(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  object(2, [`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`]);
  pages.forEach((page, i) => {
    const id = 3 + i * 3;
    const w = 595.28;
    const h = round2((w * page.height) / page.width);
    object(id, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`]);
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    object(id + 1, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    object(id + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      page.jpeg,
      '\nendstream',
    ]);
  });
  object(infoId, [`<< /Title ${pdfText(title)} /Producer (TradeAI Pro) >>`]);
  const xref = length;
  const count = infoId + 1;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id += 1) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

/** Telegram caption (HTML, under 1024 characters). */
export function reportCaption(report: PositionReport): string {
  const s = report.summary;
  const k = report.insights;
  const lines = [
    '📊 <b>India Closed Positions</b>',
    `🗓 ${escapeHtml(periodText(report))}`,
    `<i>${escapeHtml(filtersText(report.filters))}</i>`,
    '',
    `${s.netPnl >= 0 ? '🟢' : '🔴'} <b>Net ${escapeHtml(inr(s.netPnl))}</b>`,
    `Gross ${escapeHtml(inr(s.pnl))}  ·  Charges ${escapeHtml(inr(-s.charges))}`,
    `Trades <b>${s.trades}</b>  ·  Win rate <b>${s.winRate}%</b> (${s.wins}W / ${k.losses}L)`,
    k.profitFactor === null ? '' : `Profit factor <b>${k.profitFactor}</b>`,
    k.high.trades ? `🚀 HIGH P&amp;L ${escapeHtml(inr(k.high.pnl))} (${k.high.points > 0 ? '+' : ''}${round2(k.high.points)} pts)` : '',
    k.best ? `🏆 Best ${escapeHtml(inr(k.best.netPnl))} · ${escapeHtml(k.best.contract)}` : '',
    k.worst ? `⚠️ Worst ${escapeHtml(inr(k.worst.netPnl))} · ${escapeHtml(k.worst.contract)}` : '',
  ];
  return lines.filter((line, i) => line !== '' || i === 3).join('\n').slice(0, 1024);
}

