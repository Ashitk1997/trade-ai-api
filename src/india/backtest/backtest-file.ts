import sharp from 'sharp';
import { escapeHtml } from '../alerts/alert-messages';
import { imagesPdf } from '../engine/position-report';

/**
 * A backtest result as a downloadable file: a PDF (summary page, then every trade), a PNG of the summary page, or a CSV
 * of every trade. Used by the India backtest and the India Fusion AI backtest, on the web and in the app.
 */

export type FileFormat = 'pdf' | 'png' | 'csv';
export const FILE_FORMATS: FileFormat[] = ['pdf', 'png', 'csv'];
/** Rupees, or index points when no rupee result is known. */
export type FileUnit = 'RUPEES' | 'POINTS';

/** `tone`: >0 green, <0 red, 0 plain; 'gold' for an estimate. */
export type Tone = number | 'gold';
export interface FileTile { label: string; value: string; sub?: string; tone?: Tone }
export interface FileGroup { name: string; trades: number; winRate: number; value: number }
export interface FileCell { text: string; sub?: string; tone?: Tone; subTone?: Tone }
export interface FileColumn { label: string; width: number; align?: 'start' | 'end' }
/** One trade line; `day` (YYYY-MM-DD) groups them, `value` adds up to the day's total. */
export interface FileRow { day: string; value: number; cells: FileCell[] }

export interface BacktestFileModel {
  kicker: string;
  title: string;
  /** e.g. "1 Jul 2026 – 23 Dec 2026". */
  period: string;
  /** What was tested, one line. */
  filters: string;
  unit: FileUnit;
  /** True when the rupee amounts are calculated, not real prices: shown as ≈. */
  estimated: boolean;
  hero: { label: string; value: number; sub: string };
  winRate: number;
  tiles: FileTile[];
  months: Array<{ month: string; value: number }>;
  groups: { title: string; rows: FileGroup[] };
  columns: FileColumn[];
  rows: FileRow[];
  /** Footnotes on the summary page. */
  notes: string[];
  csv: { head: string[]; rows: unknown[][] };
  /** Without extension. */
  filename: string;
  generatedAt: Date;
}

export interface DownloadFile { filename: string; mimeType: string; data: string; trades: number }

const round2 = (value: number) => Math.round(value * 100) / 100;

export const inr = (value: number, sign = true) => {
  const text = `₹${Math.abs(Math.round(value)).toLocaleString('en-IN')}`;
  if (!sign) return text;
  return `${value > 0.004 ? '+' : value < -0.004 ? '−' : ''}${text}`;
};
export const pointsText = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(round2(value)).toLocaleString('en-IN')} pts`;
const valueText = (model: Pick<BacktestFileModel, 'unit' | 'estimated'>, value: number) =>
  (model.unit === 'POINTS' ? pointsText(value) : `${model.estimated ? '≈ ' : ''}${inr(value)}`);

export const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
  timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
});
export const periodLabel = (from: string, to: string) => (from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`);
const dayLong = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
  timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
});
const monthShort = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'short', year: '2-digit' });
/** IST "HH:MM" of epoch seconds. */
export const istHm = (seconds: number) => new Date((seconds + 19_800) * 1000).toISOString().slice(11, 16);
/** IST "YYYY-MM-DD" of epoch seconds. */
export const istDay = (seconds: number) => new Date((seconds + 19_800) * 1000).toISOString().slice(0, 10);

// ── CSV ───────────────────────────────────────────────────────────────────────────────────────

export const csvCell = (value: unknown) => {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** UTF-8 with a BOM, so Excel opens names and ₹ correctly. */
export function fileCsv(model: BacktestFileModel): string {
  return `\uFEFF${[model.csv.head, ...model.csv.rows].map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// ── Pages (SVG drawn by sharp) ────────────────────────────────────────────────────────────────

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
/** A whole year can be long; the CSV always has every trade. */
export const FILE_MAX_TRADES = 800;
const ROWS_PAGE = 34;

const color = (tone?: Tone) => {
  if (tone === 'gold') return GOLD;
  if (tone === undefined || Math.abs(tone) < 0.005) return '#cbd5e1';
  return tone > 0 ? GREEN : RED;
};
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const t = (x: number, y: number, value: string, size: number, fill: string, weight = 400, anchor = 'start', extra = '') =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" ${extra}>${escapeHtml(value)}</text>`;

function frame(model: BacktestFileModel, body: string, page: number, pages: number, height = H): string {
  const generated = model.generatedAt.toLocaleString('en-IN', {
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
  ${t(PAD, foot + 30, `Generated ${generated} IST · ${model.unit === 'POINTS' ? 'Results in index points' : `P&L in rupees after charges${model.estimated ? ', from calculated option prices (≈)' : ''}`}`, 14, MUTED)}
  ${t(PAD, foot + 54, 'Backtest on past prices — educational only, not investment advice. Past results do not promise future results.', 14, '#64748b')}
  ${pages > 1 ? t(W - PAD, foot + 42, `Page ${page} of ${pages}`, 15, MUTED, 600, 'end') : ''}
</svg>`;
}

function header(model: BacktestFileModel, title: string): string {
  return `${t(PAD, 82, model.kicker, 18, GOLD, 700, 'start', 'letter-spacing="2"')}
  ${t(PAD, 136, cut(title, 34), 44, STRONG, 700)}
  ${t(W - PAD, 82, model.period, 22, '#e2e8f0', 600, 'end')}
  ${t(W - PAD, 114, cut(model.filters, 70), 16, MUTED, 400, 'end')}`;
}

function ring(cx: number, cy: number, r: number, rate: number): string {
  const c = 2 * Math.PI * r;
  const on = (Math.max(0, Math.min(100, rate)) / 100) * c;
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1e2d45" stroke-width="16"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${rate >= 50 ? GREEN : RED}" stroke-width="16" stroke-linecap="round"
      stroke-dasharray="${on} ${c}" transform="rotate(-90 ${cx} ${cy})"/>
    ${t(cx, cy + 12, `${rate}%`, 36, STRONG, 700, 'middle')}
    ${t(cx, cy + 40, 'WIN RATE', 13, MUTED, 700, 'middle', 'letter-spacing="1.5"')}`;
}

const compact = (model: BacktestFileModel, value: number) => {
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  const unit = model.unit === 'POINTS' ? '' : '₹';
  if (abs >= 100_000) return `${sign}${unit}${round2(abs / 100_000)}L`;
  if (abs >= 1_000) return `${sign}${unit}${round2(abs / 1_000)}k`;
  return `${sign}${unit}${Math.round(abs)}`;
};

function monthChart(model: BacktestFileModel, x: number, y: number, w: number, h: number): string {
  const months = model.months;
  const box = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="${CARD}" stroke="${EDGE}"/>
    ${t(x + 28, y + 42, 'BY MONTH', 14, MUTED, 700, 'start', 'letter-spacing="1.5"')}
    ${t(x + w - 28, y + 42, '■ Month result   ━ Running total', 13, MUTED, 500, 'end')}`;
  if (!months.length) return `${box}${t(x + w / 2, y + h / 2 + 8, 'No trade in this backtest.', 18, MUTED, 400, 'middle')}`;
  let running = 0;
  const totals = months.map((row) => (running += row.value));
  const left = x + 96;
  const right = x + w - 28;
  const top = y + 70;
  const bottom = y + h - 46;
  const values = [...months.map((row) => row.value), ...totals, 0];
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const yOf = (value: number) => bottom - ((value - min) / span) * (bottom - top);
  const zero = yOf(0);
  const step = (right - left) / months.length;
  const barW = Math.max(4, Math.min(70, step * 0.6));
  const grid = [max, (max + min) / 2, min].map((value) => `<line x1="${left}" y1="${yOf(value)}" x2="${right}" y2="${yOf(value)}" stroke="#1b2a40" stroke-dasharray="4 6"/>
      ${t(left - 12, yOf(value) + 5, compact(model, value), 13, MUTED, 500, 'end')}`).join('');
  const bars = months.map((row, i) => {
    const cx = left + step * i + step / 2;
    const barTop = Math.min(zero, yOf(row.value));
    const height = Math.max(1.5, Math.abs(yOf(row.value) - zero));
    return `<rect x="${cx - barW / 2}" y="${barTop}" width="${barW}" height="${height}" rx="${Math.min(6, barW / 3)}" fill="${row.value >= 0 ? GREEN : RED}" fill-opacity=".9"/>`;
  }).join('');
  const points = totals.map((value, i) => `${left + step * i + step / 2},${yOf(value)}`);
  const area = `<polygon points="${left + step / 2},${zero} ${points.join(' ')} ${left + step * (months.length - 1) + step / 2},${zero}" fill="url(#area)"/>`;
  const line = `<polyline points="${points.join(' ')}" fill="none" stroke="${GOLD}" stroke-width="3" stroke-linejoin="round"/>`;
  const every = Math.max(1, Math.ceil(months.length / 12));
  const labels = months.map((row, i) => (i % every === 0 || i === months.length - 1
    ? t(left + step * i + step / 2, bottom + 28, monthShort(row.month), 12, MUTED, 500, 'middle') : '')).join('');
  return `${box}${grid}<line x1="${left}" y1="${zero}" x2="${right}" y2="${zero}" stroke="#334766"/>${area}${bars}${line}${labels}`;
}

function groups(model: BacktestFileModel, x: number, y: number, w: number, max: number): { svg: string; height: number } {
  const rowH = 58;
  const shown = model.groups.rows.slice(0, max);
  const height = 70 + Math.max(1, shown.length) * rowH + 10;
  const best = Math.max(1, ...shown.map((g) => Math.abs(g.value)));
  const track = w - 56;
  const rows = shown.map((g, i) => {
    const ry = y + 62 + i * rowH;
    return `${t(x + 28, ry + 20, cut(g.name, 60), 17, STRONG, 600)}
      ${t(x + w - 28, ry + 20, valueText(model, g.value), 17, color(g.value), 700, 'end')}
      <rect x="${x + 28}" y="${ry + 30}" width="${track}" height="6" rx="3" fill="#1b2a40"/>
      <rect x="${x + 28}" y="${ry + 30}" width="${Math.max(3, (Math.abs(g.value) / best) * track)}" height="6" rx="3" fill="${g.value >= 0 ? GREEN : RED}"/>
      ${t(x + 28, ry + 52, `${g.trades} ${g.trades === 1 ? 'trade' : 'trades'} · ${g.winRate}% win`, 13, MUTED)}`;
  }).join('');
  const more = model.groups.rows.length > shown.length
    ? t(x + w - 28, y + 42, `top ${shown.length} of ${model.groups.rows.length}`, 13, MUTED, 500, 'end') : '';
  return {
    svg: `<rect x="${x}" y="${y}" width="${w}" height="${height}" rx="22" fill="${CARD}" stroke="${EDGE}"/>
    ${t(x + 28, y + 42, model.groups.title, 14, MUTED, 700, 'start', 'letter-spacing="1.5"')}${more}
    ${shown.length ? rows : t(x + 28, y + 96, '—', 16, MUTED)}`,
    height,
  };
}

function summaryPage(model: BacktestFileModel): { svg: string; bottom: number } {
  const up = model.hero.value >= 0;
  let y = 180;
  const hero = `<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="230" rx="26" fill="${CARD}" stroke="${up ? '#1f5f4a' : '#6b2b2b'}"/>
    <rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="230" rx="26" fill="url(#${up ? 'glowUp' : 'glowDown'})"/>
    ${t(PAD + 40, y + 58, model.hero.label, 16, MUTED, 700, 'start', 'letter-spacing="2"')}
    ${t(PAD + 40, y + 134, valueText(model, model.hero.value), 72, up ? GREEN : RED, 800)}
    ${t(PAD + 40, y + 184, cut(model.hero.sub, 80), 20, '#cbd5e1', 500)}
    ${ring(W - PAD - 130, y + 112, 74, model.winRate)}`;
  y += 262;

  const cols = 4;
  const gap = 18;
  const tileW = (W - PAD * 2 - gap * (cols - 1)) / cols;
  const tileH = 124;
  const tiles = model.tiles.slice(0, 12);
  const tileSvg = tiles.map((tile, i) => {
    const x = PAD + (i % cols) * (tileW + gap);
    const ty = y + Math.floor(i / cols) * (tileH + gap);
    return `<rect x="${x}" y="${ty}" width="${tileW}" height="${tileH}" rx="18" fill="${CARD}" stroke="${EDGE}"/>
      ${t(x + 22, ty + 38, tile.label, 13, MUTED, 700, 'start', 'letter-spacing="1.2"')}
      ${t(x + 22, ty + 84, cut(tile.value, 14), 32, tile.tone === undefined ? STRONG : color(tile.tone), 700)}
      ${tile.sub ? t(x + 22, ty + 110, cut(tile.sub, 30), 13, MUTED) : ''}`;
  }).join('');
  const tileRows = Math.ceil(tiles.length / cols);
  y += tileRows * tileH + (tileRows - 1) * gap + 36;

  const chartH = 300;
  const chart = monthChart(model, PAD, y, W - PAD * 2, chartH);
  y += chartH + 36;

  const list = groups(model, PAD, y, W - PAD * 2, 6);
  y += list.height + 28;
  const notes = model.notes.flatMap((note) => wrap(note, 150)).slice(0, 8)
    .map((line, i) => t(PAD, y + i * 22, line, 14, '#94a3b8')).join('');
  y += Math.min(8, model.notes.flatMap((note) => wrap(note, 150)).length) * 22;
  return { svg: `${header(model, model.title)}${hero}${tileSvg}${chart}${list.svg}${notes}`, bottom: y };
}

function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (next.length > max && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

type Line = { kind: 'day'; day: string; trades: number; value: number; more?: boolean } | { kind: 'trade'; row: FileRow };

function tradeLines(rows: FileRow[]): Line[] {
  const totals = new Map<string, { trades: number; value: number }>();
  for (const row of rows) {
    const total = totals.get(row.day) ?? { trades: 0, value: 0 };
    totals.set(row.day, { trades: total.trades + 1, value: total.value + row.value });
  }
  const lines: Line[] = [];
  let current = '';
  for (const row of rows) {
    if (row.day !== current) {
      current = row.day;
      const total = totals.get(current)!;
      lines.push({ kind: 'day', day: current, trades: total.trades, value: round2(total.value) });
    }
    lines.push({ kind: 'trade', row });
  }
  return lines;
}

function tradesPage(model: BacktestFileModel, lines: Line[]): string {
  const total = model.columns.reduce((sum, column) => sum + column.width, 0);
  const scale = (W - PAD * 2 - 36) / total;
  let x = PAD + 18;
  const cols = model.columns.map((column) => {
    const start = x;
    x += column.width * scale;
    return { ...column, x: column.align === 'end' ? x - 10 : start, chars: Math.floor((column.width * scale) / 8.4) };
  });
  const top = 180;
  const rowH = 40;
  const head = `<rect x="${PAD}" y="${top}" width="${W - PAD * 2}" height="44" rx="12" fill="#16233a"/>
    ${cols.map((c) => t(c.x, top + 28, c.label, 13, MUTED, 700, c.align ?? 'start', 'letter-spacing="1"')).join('')}`;
  let y = top + 52;
  const body = lines.map((line) => {
    const ry = y;
    y += rowH;
    if (line.kind === 'day') {
      return `<rect x="${PAD}" y="${ry + 4}" width="${W - PAD * 2}" height="${rowH - 6}" rx="10" fill="#0e1a2c" stroke="#1d2d45"/>
        ${t(PAD + 18, ry + 28, `${dayLong(line.day)}${line.more ? '  (cont.)' : ''}`, 16, GOLD, 700)}
        ${t(W - PAD - 18, ry + 28, `${line.trades} ${line.trades === 1 ? 'trade' : 'trades'}  ·  ${valueText(model, line.value)}`, 15, color(line.value), 700, 'end')}`;
    }
    const cells = line.row.cells.map((cell, i) => {
      const c = cols[i];
      if (!c) return '';
      const last = i === cols.length - 1;
      return `${t(c.x, ry + (cell.sub ? 22 : 28), cut(cell.text, c.chars), last ? 17 : 15, cell.tone === undefined ? (i === 0 ? '#cbd5e1' : STRONG) : color(cell.tone), last ? 800 : 600, c.align ?? 'start')}
        ${cell.sub ? t(c.x, ry + 37, cut(cell.sub, Math.floor(c.chars * 1.25)), 11, cell.subTone === undefined ? '#64748b' : color(cell.subTone), 500, c.align ?? 'start') : ''}`;
    }).join('');
    return `<rect x="${PAD}" y="${ry + 6}" width="4" height="${rowH - 10}" rx="2" fill="${color(line.row.value)}"/>${cells}
      <line x1="${PAD + 12}" y1="${ry + rowH}" x2="${W - PAD - 12}" y2="${ry + rowH}" stroke="#15233a"/>`;
  }).join('');
  return `${header(model, 'Trades')}${head}${body}`;
}

function pageSvgs(model: BacktestFileModel): string[] {
  const shown = model.rows.slice(0, FILE_MAX_TRADES);
  const chunks: Line[][] = [];
  // A day that goes on to the next page gets its header again there.
  let chunk: Line[] = [];
  let day: Extract<Line, { kind: 'day' }> | undefined;
  for (const line of tradeLines(shown)) {
    if (chunk.length === ROWS_PAGE || (line.kind === 'day' && chunk.length === ROWS_PAGE - 1)) {
      chunks.push(chunk);
      chunk = line.kind === 'trade' && day ? [{ ...day, more: true }] : [];
    }
    if (line.kind === 'day') day = line;
    chunk.push(line);
  }
  if (chunk.length) chunks.push(chunk);
  const pages = 1 + chunks.length;
  const svgs = [frame(model, summaryPage(model).svg, 1, pages)];
  chunks.forEach((part, i) => {
    const more = i === chunks.length - 1 && model.rows.length > shown.length
      ? t(W / 2, H - 120, `Showing the first ${FILE_MAX_TRADES} of ${model.rows.length} trades. The CSV has every trade.`, 16, GOLD, 600, 'middle')
      : '';
    svgs.push(frame(model, tradesPage(model, part) + more, i + 2, pages));
  });
  return svgs;
}

export async function filePng(model: BacktestFileModel): Promise<Buffer> {
  const summary = summaryPage(model);
  return sharp(Buffer.from(frame(model, summary.svg, 1, 1, summary.bottom + 130))).flatten({ background: '#060b15' }).png().toBuffer();
}

export async function filePdf(model: BacktestFileModel): Promise<Buffer> {
  // One page after the other: all at once a long backtest needs too much memory and every core of a small server.
  const pages: Array<{ jpeg: Buffer; width: number; height: number }> = [];
  for (const svg of pageSvgs(model)) {
    const page = await sharp(Buffer.from(svg))
      .flatten({ background: '#060b15' })
      .jpeg({ quality: 84, chromaSubsampling: '4:4:4' })
      .toBuffer({ resolveWithObject: true });
    pages.push({ jpeg: page.data, width: page.info.width, height: page.info.height });
  }
  return imagesPdf(pages, `${model.title} ${model.period}`);
}

/** The file as base64 in JSON, so the web and the app download it the same way they call the API. */
export async function backtestFile(model: BacktestFileModel, format: FileFormat): Promise<DownloadFile> {
  const trades = model.rows.length;
  if (format === 'csv') {
    return { filename: `${model.filename}.csv`, mimeType: 'text/csv', data: Buffer.from(fileCsv(model), 'utf8').toString('base64'), trades };
  }
  if (format === 'png') return { filename: `${model.filename}.png`, mimeType: 'image/png', data: (await filePng(model)).toString('base64'), trades };
  return { filename: `${model.filename}.pdf`, mimeType: 'application/pdf', data: (await filePdf(model)).toString('base64'), trades };
}

/** A file name part: lower case letters, digits and dashes. */
export const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
