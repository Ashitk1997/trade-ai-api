import sharp from 'sharp';
import { escapeHtml } from '../alerts/alert-messages';
import { csvCell, istDay, istHm, type DownloadFile } from '../backtest/backtest-file';
import { imagesPdf } from '../engine/position-report';
import { timeframeName } from './stock-messages';
import { DAY_TF, type StockView } from './stock-rules';

/** The Nifty 500 page as a file: the stocks or the results of the years (with the page's filters), or the newest signals, as a PDF or a CSV. */

export const STOCK_LISTS = ['watch', 'signals'] as const;
export const STOCK_FILTERS = ['all', 'buy', 'sell', 'above', 'range', 'star', 'up', 'down', 'high', 'low'] as const;
export type StockFilter = (typeof STOCK_FILTERS)[number];
const FILTER_NAMES: Record<StockFilter, string> = {
  all: 'All stocks', buy: 'BUY running', sell: 'Weak (SELL)', above: 'Above cloud', range: 'Consolidation', star: 'Starred',
  up: 'Up this year', down: 'Down this year', high: 'Near 52-week high', low: 'Near 52-week low',
};
export const YEAR_SORTS = ['up', 'down', 'name'] as const;
export type YearSort = (typeof YEAR_SORTS)[number];
/** Percent from the 52-week high or low that still counts as near. */
const NEAR = 5;

export interface ExportStock {
  symbol: string; name: string; industry: string; price?: number; changePercent?: number;
  view: Omit<StockView, 'symbol'> | null;
  year?: { change?: number; years: Array<number | null>; high: number; low: number; fromHigh: number; fromLow: number };
}
export interface ExportSignal {
  symbol: string; side: string; barTime: number; entry: number; stopLoss: number; parts: unknown[];
  exitReason?: string; exitPrice?: number; exitTime?: number; percent?: number; open: boolean;
}
type Tone = 'good' | 'bad' | 'warn';
type Cell = string | { text: string; tone?: Tone };
export interface StockTable {
  title: string;
  /** What was picked, one line. */
  filters: string;
  columns: Array<{ label: string; width: number; end?: boolean }>;
  rows: Cell[][];
  csv: { head: string[]; rows: unknown[][] };
  notes: string;
  /** Without extension. */
  filename: string;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const price = (value?: number) => (value === undefined ? '—' : `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const percent = (value?: number): Cell => (value === undefined ? '—' : {
  text: `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(2)}%`, tone: value > 0 ? 'good' : value < 0 ? 'bad' : undefined,
});
/** A candle's start in India; day candles without a clock. */
const candle = (time: number | undefined, timeframe: number) => (time ? `${istDay(time)}${timeframe >= DAY_TF ? '' : ` ${istHm(time)}`}` : '');
const side = (value: string, text = value): Cell => ({ text, tone: value === 'BUY' ? 'good' : 'bad' });

/** The same rows in the same order as the page (web and app: lib/india-stocks.ts, pickStocks). */
export function pickStocks<T extends ExportStock>(rows: T[], filter: StockFilter, stars: string[], search = '', industry = ''): T[] {
  const text = search.trim().toLowerCase();
  const matches = ({ symbol, view }: T) => {
    if (filter === 'all') return true;
    if (filter === 'star') return stars.includes(symbol);
    if (filter === 'above') return view?.zone === 'ABOVE' && !view.range;
    if (filter === 'range') return Boolean(view && (view.range || view.zone === 'INSIDE'));
    return view?.signal?.side === (filter === 'buy' ? 'BUY' : 'SELL');
  };
  return rows
    .filter((row) => matches(row) && (!industry || row.industry === industry)
      && (!text || row.symbol.toLowerCase().includes(text) || row.name.toLowerCase().includes(text)))
    .sort((a, b) => (b.view?.signal?.barTime ?? 0) - (a.view?.signal?.barTime ?? 0) || a.symbol.localeCompare(b.symbol));
}

/** The page of the years, as the web and the app show it (lib/india-stocks.ts, pickYears). */
export function pickYears<T extends ExportStock>(rows: T[], filter: StockFilter, stars: string[], search = '', industry = '', sort: YearSort = 'up'): T[] {
  const matches = ({ year }: T) => {
    if (filter === 'up') return (year?.change ?? 0) > 0;
    if (filter === 'down') return (year?.change ?? 0) < 0;
    if (filter === 'high') return Boolean(year && year.fromHigh >= -NEAR);
    if (filter === 'low') return Boolean(year && year.fromLow <= NEAR);
    return true;
  };
  const listed = pickStocks(rows, filter === 'star' ? 'star' : 'all', stars, search, industry).filter(matches);
  if (sort === 'name') return listed.sort((a, b) => a.symbol.localeCompare(b.symbol));
  // Without a result for this year last, either way.
  const value = ({ year }: T) => (year?.change === undefined ? Infinity : year.change * (sort === 'up' ? -1 : 1));
  return listed.sort((a, b) => (value(a) === value(b) ? a.symbol.localeCompare(b.symbol) : value(a) - value(b)));
}

function trend(view: ExportStock['view']): { text: string; tone?: Tone } {
  if (!view) return { text: 'Not enough candles' };
  if (view.range || view.zone === 'INSIDE') return { text: 'Consolidation', tone: 'warn' };
  return view.zone === 'ABOVE' ? { text: 'Above cloud', tone: 'good' } : { text: 'Below cloud', tone: 'bad' };
}

export function watchTable(
  rows: ExportStock[], { timeframe, barTime, filter, search = '', industry = '', now }: {
    timeframe: number; barTime: number; filter: StockFilter; search?: string; industry?: string; now: number;
  },
): StockTable {
  const tf = timeframeName(timeframe);
  const gain = ({ view, price: last }: ExportStock) => (view?.signal && last !== undefined
    ? round2((last / view.signal.entry - 1) * 100 * (view.signal.side === 'BUY' ? 1 : -1)) : undefined);
  return {
    title: `Nifty 500 watch · ${tf}`,
    filters: [
      FILTER_NAMES[filter], industry, search.trim() && `"${search.trim()}"`, `${rows.length} ${rows.length === 1 ? 'stock' : 'stocks'}`,
      barTime ? `candle ${candle(barTime, timeframe)}` : '',
    ].filter(Boolean).join(' · '),
    columns: [
      { label: 'STOCK', width: 150 }, { label: 'PRICE', width: 105, end: true }, { label: 'DAY', width: 80, end: true }, { label: 'TREND', width: 140 },
      { label: 'SIGNAL', width: 152 }, { label: 'SIGNAL CANDLE', width: 145 }, { label: 'ENTRY', width: 105, end: true },
      { label: 'SL', width: 105, end: true }, { label: 'SINCE ENTRY', width: 105, end: true },
    ],
    rows: rows.map((row) => {
      const signal = row.view?.signal;
      return [
        row.symbol, price(row.price), percent(row.changePercent), trend(row.view),
        signal ? side(signal.side, `${signal.side}${signal.parts ? ` · ${signal.parts}/3 booked` : ''}`) : '—',
        candle(signal?.barTime, timeframe) || '—', price(signal?.entry), price(signal?.stopLoss), percent(gain(row)),
      ];
    }),
    csv: {
      head: [
        'Symbol', 'Company', 'Industry', 'Timeframe', 'Price', 'Day %', 'Trend', 'Consolidation reason', 'Signal', 'Signal candle (IST)', 'Entry', 'SL',
        'Parts booked', 'Since entry %', 'Conversion line', 'Base line', 'Cloud top', 'Cloud bottom',
      ],
      rows: rows.map((row) => {
        const { view } = row;
        const signal = view?.signal;
        const exact = (value?: number) => (value === undefined ? undefined : round2(value));
        return [
          row.symbol, row.name, row.industry, tf, row.price, row.changePercent, trend(view).text, view?.range, signal?.side,
          candle(signal?.barTime, timeframe), exact(signal?.entry), exact(signal?.stopLoss), signal?.parts, gain(row),
          exact(view?.conversion), exact(view?.base), exact(view?.cloudTop), exact(view?.cloudBottom),
        ];
      }),
    },
    notes: 'Ichimoku Cloud on closed candles. SELL is information only.',
    filename: `nifty500-watch-${tf.toLowerCase()}-${filter}-${istDay(now)}`,
  };
}

export function yearsTable(
  rows: ExportStock[], { barTime, filter, search = '', industry = '', now }: {
    barTime: number; filter: StockFilter; search?: string; industry?: string; now: number;
  },
): StockTable {
  const year = Number(istDay(now).slice(0, 4));
  const before = [1, 2, 3, 4, 5].map((ago) => String(year - ago));
  return {
    title: 'Nifty 500 · results by year',
    filters: [
      FILTER_NAMES[filter], industry, search.trim() && `"${search.trim()}"`, `${rows.length} ${rows.length === 1 ? 'stock' : 'stocks'}`,
      barTime ? `day candles up to ${istDay(barTime)}` : '',
    ].filter(Boolean).join(' · '),
    columns: [
      { label: 'STOCK', width: 140 }, { label: 'PRICE', width: 100, end: true }, { label: `${year} SO FAR`, width: 100, end: true },
      ...before.map((label) => ({ label, width: 88, end: true })),
      { label: '52W HIGH', width: 105, end: true }, { label: 'FROM HIGH', width: 95, end: true },
      { label: '52W LOW', width: 105, end: true }, { label: 'FROM LOW', width: 95, end: true },
    ],
    rows: rows.map(({ symbol, price: last, year: y }) => [
      symbol, price(last), percent(y?.change), ...before.map((_, i) => percent(y?.years[i] ?? undefined)),
      price(y?.high), percent(y?.fromHigh), price(y?.low), percent(y?.fromLow),
    ]),
    csv: {
      head: [
        'Symbol', 'Company', 'Industry', 'Price', `${year} so far %`, ...before.map((label) => `${label} %`),
        '52-week high', 'From high %', '52-week low', 'From low %',
      ],
      rows: rows.map(({ symbol, name, industry: field, price: last, year: y }) => [
        symbol, name, field, last, y?.change, ...before.map((_, i) => y?.years[i]), y?.high, y?.fromHigh, y?.low, y?.fromLow,
      ]),
    },
    notes: 'Price change only, without dividends. — : not listed the whole year.',
    filename: `nifty500-years-${filter}-${istDay(now)}`,
  };
}

function result(signal: ExportSignal): string {
  if (signal.open) return signal.parts.length ? `${signal.parts.length}/3 booked · open` : 'Open';
  return signal.exitReason === 'STOP_LOSS' ? 'Stop loss' : signal.exitReason === 'CLOUD' ? 'Back at the cloud' : 'Left the index';
}

export function signalsTable(rows: ExportSignal[], { timeframe, now }: { timeframe: number; now: number }): StockTable {
  const tf = timeframeName(timeframe);
  return {
    title: `Nifty 500 signals · ${tf}`,
    filters: `Newest ${rows.length} ${rows.length === 1 ? 'signal' : 'signals'}`,
    columns: [
      { label: 'CANDLE', width: 160 }, { label: 'STOCK', width: 160 }, { label: 'SIDE', width: 75 }, { label: 'ENTRY', width: 110, end: true },
      { label: 'SL', width: 110, end: true }, { label: 'STATUS', width: 190 }, { label: 'EXIT', width: 110, end: true }, { label: 'RESULT', width: 100, end: true },
    ],
    rows: rows.map((row) => [
      candle(row.barTime, timeframe), row.symbol, side(row.side), price(row.entry), price(row.stopLoss), result(row), price(row.exitPrice), percent(row.percent),
    ]),
    csv: {
      head: ['Candle (IST)', 'Symbol', 'Timeframe', 'Side', 'Entry', 'SL', 'Status', 'Parts booked', 'Exit', 'Exit candle (IST)', 'Result %'],
      rows: rows.map((row) => [
        candle(row.barTime, timeframe), row.symbol, tf, row.side, row.entry, row.stopLoss, result(row), row.parts.length, row.exitPrice,
        candle(row.exitTime, timeframe), row.percent,
      ]),
    },
    notes: 'Entry is the close of the signal candle. The result counts a third at each exit, before charges.',
    filename: `nifty500-signals-${tf.toLowerCase()}-${istDay(now)}`,
  };
}

/** UTF-8 with a BOM, so Excel opens it correctly. */
export const stockCsv = ({ csv }: StockTable) => `\uFEFF${[csv.head, ...csv.rows].map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;

const W = 1240;
const H = 1754;
const PAD = 56;
const SCALE = 1.25;
const ROW = 34;
export const ROWS_PAGE = 42;
const TONES: Record<Tone, string> = { good: '#34d399', bad: '#f87171', warn: '#f5c451' };
const FONT = 'Segoe UI, DejaVu Sans, Noto Sans, Arial, sans-serif';
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const t = (x: number, y: number, value: string, size: number, fill: string, weight = 400, end = false) =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${end ? 'end' : 'start'}">${escapeHtml(value)}</text>`;

function page(table: StockTable, rows: Cell[][], number: number, pages: number, now: number): string {
  const scale = (W - PAD * 2 - 28) / table.columns.reduce((sum, column) => sum + column.width, 0);
  let left = PAD + 14;
  const columns = table.columns.map((column) => {
    const start = left;
    left += column.width * scale;
    return { ...column, x: column.end ? left - 22 : start, chars: Math.floor((column.width * scale) / 8.4) };
  });
  const top = 150;
  const body = rows.map((cells, i) => {
    const y = top + 44 + i * ROW;
    return `${i % 2 ? `<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="${ROW}" fill="#0f1b2e"/>` : ''}${cells.map((cell, k) => {
      const { text, tone } = typeof cell === 'string' ? { text: cell, tone: undefined } : cell;
      return t(columns[k].x, y + 23, cut(text, columns[k].chars), 15, tone ? TONES[tone] : '#e2e8f0', columns[k].label === 'STOCK' ? 700 : 500, columns[k].end);
    }).join('')}`;
  }).join('');
  const foot = H - 74;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W * SCALE}" height="${Math.round(H * SCALE)}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#0a1322"/><rect width="${W}" height="8" fill="#f5c451"/>
  ${t(PAD, 78, table.title, 36, '#f1f5f9', 700)}${t(PAD, 114, cut(table.filters, 120), 17, '#8ea3bf')}
  <rect x="${PAD}" y="${top}" width="${W - PAD * 2}" height="40" rx="8" fill="#16233a"/>
  ${columns.map((column) => t(column.x, top + 26, column.label, 13, '#8ea3bf', 700, column.end)).join('')}${body}
  ${t(PAD, foot + 24, `Made ${istDay(now)} ${istHm(now)} IST · ${table.notes}`, 14, '#8ea3bf')}
  ${t(PAD, foot + 46, 'Educational only, not investment advice.', 14, '#64748b')}${t(W - PAD, foot + 24, `Page ${number} of ${pages}`, 14, '#8ea3bf', 600, true)}
</svg>`;
}

export async function stockPdf(table: StockTable, now: number): Promise<Buffer> {
  const pages = Math.max(1, Math.ceil(table.rows.length / ROWS_PAGE));
  const images = await Promise.all(Array.from({ length: pages }, (_, i) => sharp(
    Buffer.from(page(table, table.rows.slice(i * ROWS_PAGE, (i + 1) * ROWS_PAGE), i + 1, pages, now)),
  ).flatten({ background: '#0a1322' }).jpeg({ quality: 84, chromaSubsampling: '4:4:4' }).toBuffer({ resolveWithObject: true })));
  return imagesPdf(images.map(({ data, info }) => ({ jpeg: data, width: info.width, height: info.height })), table.title);
}

/** The file as base64 in JSON, like the other downloads. `trades` is the number of rows. */
export async function stockFile(table: StockTable, format: 'pdf' | 'csv', now: number): Promise<DownloadFile> {
  const data = format === 'csv' ? Buffer.from(stockCsv(table), 'utf8') : await stockPdf(table, now);
  return {
    filename: `${table.filename}.${format}`, mimeType: format === 'csv' ? 'text/csv' : 'application/pdf',
    data: data.toString('base64'), trades: table.rows.length,
  };
}
