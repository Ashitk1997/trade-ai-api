import sharp from 'sharp';
import { formatPriceString, priceDifferenceToPips } from '../candlestick-strategies/core/pip-calculation.util';
import { emaLadderReportGrossPoints } from '../strategies/ema-200-cross.strategy';
import { StrategyId } from '../strategies/strategy.types';
import { istCalendarDate } from '../strategies/strategy-ist-calendar.util';

export type TelegramAlertRecord = {
  dayKey: string;
  key: string;
  strategyId: StrategyId;
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  openedAt: number;
  closedAt?: number;
  exit: 'OPEN' | 'TP1' | 'TP2' | 'TP3' | 'SL';
  exitPrice?: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  slHit: boolean;
  grossPoints: number;
  timeIst: string;
  /** Telegram group message id (find in group chat). */
  messageId?: number;
  /** False when saved to DB but Bot API send failed (network / timeout). */
  telegramDelivered?: boolean;
};

/** Slim row for auto-trade UI — today’s sent alerts (IST day). */
export type TelegramAlertTodaySummary = {
  strategyId: StrategyId;
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  timeIst: string;
  key: string;
  exit: TelegramAlertRecord['exit'];
  messageId?: number;
  openedAt: number;
};

export type TelegramAlertFeedItem = TelegramAlertTodaySummary & {
  accountId: string;
  accountLabel: string;
  sessionId: string;
};

export type TelegramAlertWatchLane = {
  strategyId: StrategyId;
  role: 'primary' | 'addon';
  accountId: string;
  accountLabel: string;
  symbol: string;
  alertsEnabled: boolean;
  lastSignal?: 'BUY' | 'SELL' | 'HOLD';
  alertsToday: number;
};

export type TelegramAlertsFeed = {
  dayKey: string;
  telegramConfigured: boolean;
  deliveryChatId?: string;
  availableDays: string[];
  lanes: TelegramAlertWatchLane[];
  byStrategy: Array<{
    strategyId: StrategyId;
    count: number;
    alerts: TelegramAlertFeedItem[];
  }>;
  alerts: TelegramAlertFeedItem[];
};

export type TelegramDailySummary = {
  dayKey: string;
  signals: number;
  wins: number;
  losses: number;
  open: number;
  breakeven: number;
  winRate: number;
  grossPoints: number;
  winPoints: number;
  lossPoints: number;
  profitFactor: number | null;
  tp1Hits: number;
  tp2Hits: number;
  tp3Hits: number;
  tpHitsAny: number;
  slHits: number;
};

const REPORT_LOT_SIZE = '100';

/** P&L on Telegram report images always uses this lot size (not live session volume). */
export const TELEGRAM_REPORT_LOTS_DEFAULT = 0.01;

export function telegramReportLots(): number {
  const raw = Number(process.env.TELEGRAM_REPORT_LOTS ?? TELEGRAM_REPORT_LOTS_DEFAULT);
  return Number.isFinite(raw) && raw > 0 ? raw : TELEGRAM_REPORT_LOTS_DEFAULT;
}
const REPORT_HEADERS = [
  'Date (IST)',
  'Indian time',
  'Gold time',
  'Script',
  'Strategy',
  'Entry',
  'Exit',
  'Lot size (pips)',
  'Lots',
  'SL',
  'Points',
  'Pips',
  'P&L ($)',
  'P&L (₹)',
  'Status',
] as const;

export function istHourMinute(nowMs = Date.now()): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(nowMs));
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { hour: pick('hour'), minute: pick('minute') };
}

export function previousIstCalendarDate(nowMs = Date.now()): string {
  const today = istCalendarDate(Math.floor(nowMs / 1000));
  const [y, m, d] = today.split('-').map(Number);
  const noonUtc = Date.UTC(y, m - 1, d, 6, 30, 0) - 86_400_000;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(noonUtc));
}

export function istTimeLabel(unixMs: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(unixMs));
}

export function grossPointsForExit(side: 'BUY' | 'SELL', entry: number, exit: number): number {
  const raw = side === 'BUY' ? exit - entry : entry - exit;
  return Math.round(raw * 100) / 100;
}

export function createTelegramAlertRecord(input: {
  dayKey: string;
  key: string;
  strategyId: StrategyId;
  symbol: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  openedAt: number;
  messageId?: number;
  telegramDelivered?: boolean;
}): TelegramAlertRecord {
  return {
    ...input,
    telegramDelivered: input.telegramDelivered ?? Boolean(input.messageId),
    closedAt: undefined,
    exit: 'OPEN',
    exitPrice: undefined,
    tp1Hit: false,
    tp2Hit: false,
    tp3Hit: false,
    slHit: false,
    grossPoints: 0,
    timeIst: istTimeLabel(input.openedAt),
    messageId: input.messageId,
  };
}

export function summarizeTelegramAlertsToday(
  records: TelegramAlertRecord[],
  dayKey = istCalendarDate(Math.floor(Date.now() / 1000)),
): TelegramAlertTodaySummary[] {
  return records
    .filter((row) => row.dayKey === dayKey)
    .sort((a, b) => b.openedAt - a.openedAt)
    .map((row) => ({
      strategyId: row.strategyId,
      symbol: row.symbol,
      side: row.side,
      entry: row.entry,
      stopLoss: row.stopLoss,
      tp1: row.tp1,
      timeIst: row.timeIst,
      key: row.key,
      exit: row.exit,
      messageId: row.messageId,
      openedAt: row.openedAt,
    }));
}

export function applyTelegramHit(
  record: TelegramAlertRecord,
  kind: 'TP1' | 'TP2' | 'TP3' | 'SL',
  price: number,
): TelegramAlertRecord {
  const next = { ...record, closedAt: record.closedAt ?? Date.now() };
  if (kind === 'TP1') next.tp1Hit = true;
  if (kind === 'TP2') next.tp2Hit = true;
  if (kind === 'TP3') {
    next.tp3Hit = true;
    next.exit = 'TP3';
    next.exitPrice = price;
    next.grossPoints = grossPointsForExit(next.side, next.entry, price);
  }
  if (kind === 'SL') {
    next.slHit = true;
    next.exit = 'SL';
    next.exitPrice = price;
    if (
      (
        next.strategyId === 'GOLD_SCALP'
        || next.strategyId === 'GOLD_SCALP_2H4'
        || next.strategyId === 'GOLD_SCALP_SWEEP'
        || next.strategyId === 'GOLD_SCALP_H1'
        || next.strategyId === 'GOLD_SCALP_M5'
      )
      && (next.tp1Hit || next.tp2Hit || next.tp3Hit)
    ) {
      next.grossPoints = emaLadderReportGrossPoints(
        {
          side: next.side,
          entryPrice: next.entry,
          takeProfit1: next.tp1,
          takeProfit2: next.tp2,
          takeProfit3: next.tp3,
        },
        {
          exit: 'STOP_LOSS',
          exitPrice: price,
          tp1Hit: next.tp1Hit,
          tp2Hit: next.tp2Hit,
          tp3Hit: next.tp3Hit,
        },
      );
    } else {
      next.grossPoints = grossPointsForExit(next.side, next.entry, price);
    }
  }
  return next;
}

export function summarizeTelegramDay(records: TelegramAlertRecord[], dayKey: string): TelegramDailySummary {
  const rows = records.filter((row) => row.dayKey === dayKey);
  let wins = 0;
  let losses = 0;
  let open = 0;
  let grossPoints = 0;
  let winPoints = 0;
  let lossPoints = 0;
  let tp1Hits = 0;
  let tp2Hits = 0;
  let tp3Hits = 0;
  let tpHitsAny = 0;
  let slHits = 0;
  for (const row of rows) {
    grossPoints += row.grossPoints;
    if (row.grossPoints > 0) winPoints += row.grossPoints;
    if (row.grossPoints < 0) lossPoints += Math.abs(row.grossPoints);
    if (row.tp1Hit) tp1Hits += 1;
    if (row.tp2Hit) tp2Hits += 1;
    if (row.tp3Hit) tp3Hits += 1;
    if (row.tp1Hit || row.tp2Hit || row.tp3Hit) tpHitsAny += 1;
    if (row.slHit) slHits += 1;
    if (row.exit === 'TP3' && row.grossPoints > 0) wins += 1;
    else if (row.exit === 'SL') losses += 1;
    else if (row.exit === 'OPEN') open += 1;
  }
  const closed = wins + losses;
  const winRate = closed > 0 ? (wins / closed) * 100 : 0;
  const winPts = Math.round(winPoints * 100) / 100;
  const lossPts = Math.round(lossPoints * 100) / 100;
  return {
    dayKey,
    signals: rows.length,
    wins,
    losses,
    open,
    breakeven: rows.length - wins - losses - open,
    winRate: Math.round(winRate * 10) / 10,
    grossPoints: Math.round(grossPoints * 100) / 100,
    winPoints: winPts,
    lossPoints: lossPts,
    profitFactor: lossPts > 0 ? Math.round((winPts / lossPts) * 100) / 100 : null,
    tp1Hits,
    tp2Hits,
    tp3Hits,
    tpHitsAny,
    slHits,
  };
}

function formatSheetDay(dayKey: string): string {
  const [year, month, day] = dayKey.split('-').map(Number);
  const noon = new Date(Date.UTC(year, month - 1, day, 6, 30, 0));
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'long',
    weekday: 'long',
  }).formatToParts(noon);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('day')}-${pick('month')} ${pick('weekday')}`;
}

function clockIstFromMs(ms: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

function clockGoldFromMs(ms: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

function formatPoints(points: number): string {
  return `${points > 0 ? '+' : ''}${points.toFixed(2)}`;
}

function formatPips(symbol: string, points: number): string {
  const pips = Math.round(priceDifferenceToPips(symbol, points));
  return `${pips > 0 ? '+' : ''}${pips}`;
}

function pnlUsd(points: number, lots: number): number {
  return Math.round(points * lots * 100 * 100) / 100;
}

function formatPnlUsd(usd: number): string {
  const sign = usd < 0 ? '-' : '';
  return `${sign}$${Math.abs(usd).toFixed(2)}`;
}

function formatPnlInr(usd: number, usdInr: number | undefined): string {
  if (usdInr === undefined) return '—';
  const inr = usd * usdInr;
  const sign = inr < 0 ? '-' : '';
  const body = Math.abs(inr).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}₹${body}`;
}

function formatTelegramTradeStatus(row: TelegramAlertRecord): string {
  if (row.exit === 'OPEN') return 'OPEN';
  if (row.tp3Hit || row.exit === 'TP3') return 'ALL TARGET HIT';
  if (row.tp2Hit) return 'TP1 HIT · TP2 HIT';
  if (row.tp1Hit) return 'TP1 HIT';
  if (row.slHit || row.exit === 'SL') return 'SL HIT';
  return row.exit;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

type SheetRow = {
  cells: string[];
  fill?: 'day' | 'grand';
  sign?: number;
  bold?: boolean;
};

function sheetRowsForTrades(
  trades: TelegramAlertRecord[],
  symbol: string,
  lots: number,
  usdInr: number | undefined,
): SheetRow[] {
  const sorted = [...trades].sort((a, b) => a.openedAt - b.openedAt);
  const rows: SheetRow[] = [];
  let dayUsd = 0;
  const dayKey = sorted[0]?.dayKey ?? '';
  for (const trade of sorted) {
    const exitPx = trade.exitPrice ?? trade.entry;
    const usd = pnlUsd(trade.grossPoints, lots);
    dayUsd += usd;
    const sign = trade.grossPoints > 0 ? 1 : trade.grossPoints < 0 ? -1 : 0;
    rows.push({
      cells: [
        formatSheetDay(trade.dayKey),
        clockIstFromMs(trade.openedAt),
        clockGoldFromMs(trade.openedAt),
        `${symbol} ${trade.side}`,
        trade.strategyId.replaceAll('_', ' '),
        formatPriceString(symbol, trade.entry),
        formatPriceString(symbol, exitPx),
        REPORT_LOT_SIZE,
        String(lots),
        formatPriceString(symbol, trade.stopLoss),
        formatPoints(trade.grossPoints),
        formatPips(symbol, trade.grossPoints),
        formatPnlUsd(usd),
        formatPnlInr(usd, usdInr),
        formatTelegramTradeStatus(trade),
      ],
      sign,
    });
  }
  if (sorted.length > 0) {
    rows.push({
      cells: [
        'Day total',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        formatPnlUsd(dayUsd),
        formatPnlInr(dayUsd, usdInr),
        '',
      ],
      fill: 'day',
      bold: true,
      sign: dayUsd > 0 ? 1 : dayUsd < 0 ? -1 : 0,
    });
    rows.push({
      cells: [
        'Grand total',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        formatPnlUsd(dayUsd),
        formatPnlInr(dayUsd, usdInr),
        '',
      ],
      fill: 'grand',
      bold: true,
      sign: dayUsd > 0 ? 1 : dayUsd < 0 ? -1 : 0,
    });
  }
  return rows;
}

function rowFill(fill?: SheetRow['fill']): string {
  if (fill === 'day') return '#f3eee8';
  if (fill === 'grand') return '#dfd5cb';
  return '#ffffff';
}

function textFill(sign?: number, header = false): string {
  if (header) return '#4a3f36';
  if (sign && sign > 0) return '#0f7a3a';
  if (sign && sign < 0) return '#c62828';
  return '#2a221c';
}

export function buildTelegramDailyReportSvg(input: {
  dayKey: string;
  symbol: string;
  strategyLabel: string;
  summary: TelegramDailySummary;
  trades: TelegramAlertRecord[];
  lots?: number;
  /** Missing: no rate is known, and the INR column shows a dash. */
  usdInr?: number;
}): string {
  const lots = input.lots ?? telegramReportLots();
  const { usdInr } = input;
  const width = 1760;
  const margin = 20;
  const tableWidth = width - margin * 2;
  const rowH = 26;
  const colWeights = [12, 10, 10, 14, 11, 7, 7, 7, 6, 7, 7, 6, 8, 8, 10];
  const weightSum = colWeights.reduce((s, w) => s + w, 0);
  const colWidths = colWeights.map((w) => (tableWidth * w) / weightSum);

  const sheetRows = sheetRowsForTrades(input.trades, input.symbol, lots, usdInr);
  const headerBlock = 140;
  const sectionHeader = 28;
  const tableRows = sheetRows.length + 1;
  const height = headerBlock + sectionHeader + 10 + tableRows * rowH + 24;

  const parts: string[] = [];
  const svgText = (
    x: number,
    y: number,
    text: string,
    opts?: { size?: number; weight?: number | string; fill?: string; anchor?: 'start' | 'middle' },
  ) => {
    const size = opts?.size ?? 12;
    const weight = opts?.weight ?? 'normal';
    const fill = opts?.fill ?? '#2a221c';
    const anchor = opts?.anchor ?? 'start';
    parts.push(
      `<text x="${x}" y="${y}" font-family="Segoe UI,Arial,sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeXml(text)}</text>`,
    );
  };

  parts.push(`<rect width="${width}" height="${height}" fill="#fdf8f2"/>`);
  parts.push(`<rect x="0" y="0" width="${width}" height="42" fill="#e07a1c"/>`);
  svgText(width / 2, 27, 'Backtest performance sheet', { size: 16, weight: 700, fill: '#fff8f0', anchor: 'middle' });

  let y = 58;
  svgText(margin, y, `${input.strategyLabel}   ${input.symbol}`, { size: 16, weight: 700, fill: '#1a130e' });
  y += 22;
  svgText(margin, y, `Daily alerts · ${input.dayKey} (IST) · Lots ${lots}`, { size: 12, fill: '#5c5048' });
  y += 18;
  svgText(
    margin,
    y,
    `TP1 ${input.summary.tp1Hits} · TP2 ${input.summary.tp2Hits} · TP3 ${input.summary.tp3Hits} · All TP ${input.summary.tpHitsAny} · SL ${input.summary.slHits}`,
    { size: 12, fill: '#5c5048' },
  );
  y += 22;

  parts.push(`<rect x="${margin}" y="${y}" width="${tableWidth}" height="${sectionHeader}" fill="#ece6de"/>`);
  svgText(margin + 8, y + 17, 'Telegram alert trades', { size: 12, weight: 700, fill: '#3b3028' });
  y += sectionHeader + 10;

  const drawDataRow = (cells: string[], rowY: number, header: boolean, row?: SheetRow) => {
    let x = margin;
    cells.forEach((cell, index) => {
      const w = colWidths[index];
      parts.push(
        `<rect x="${x}" y="${rowY}" width="${w}" height="${rowH}" fill="${header ? '#f7f2eb' : rowFill(row?.fill)}" stroke="#e6ddd3" stroke-width="1"/>`,
      );
      const align = header ? 'middle' : index >= 5 ? 'middle' : 'start';
      const tx = align === 'middle' ? x + w / 2 : x + 6;
      svgText(tx, rowY + rowH / 2 + 4, cell, {
        size: header || row?.bold ? 11 : 12,
        weight: header || row?.bold ? 700 : 400,
        fill: textFill(row?.sign, header),
        anchor: align,
      });
      x += w;
    });
  };

  drawDataRow([...REPORT_HEADERS], y, true);
  y += rowH;

  if (input.trades.length === 0) {
    parts.push(`<rect x="${margin}" y="${y}" width="${tableWidth}" height="${rowH}" fill="#ffffff" stroke="#e6ddd3"/>`);
    svgText(margin + 12, y + rowH / 2 + 4, 'No Telegram alerts on this day.', { fill: '#5c5048' });
    y += rowH;
  } else {
    for (const row of sheetRows) {
      drawDataRow(row.cells, y, false, row);
      y += rowH;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${parts.join('')}</svg>`;
}

export async function svgToPngBuffer(svg: string): Promise<Buffer | undefined> {
  try {
    return await sharp(Buffer.from(svg), { density: 150 }).png().toBuffer();
  } catch {
    return undefined;
  }
}

function captionLines(summary: TelegramDailySummary, symbol: string): string[] {
  const wl = `${summary.wins}/${summary.losses}`;
  const pts = summary.grossPoints > 0 ? `+${summary.grossPoints}` : String(summary.grossPoints);
  const pf = summary.profitFactor === null ? '—' : summary.profitFactor.toFixed(2);
  return [
    `📊 Daily alert report · ${summary.dayKey} (IST)`,
    '',
    symbol,
    `Signals ${summary.signals}  ·  W/L ${wl}  ·  Pts ${pts}`,
    `Win rate ${summary.winRate.toFixed(1)}%  ·  PF ${pf}`,
    `TP1 ${summary.tp1Hits}  ·  TP2 ${summary.tp2Hits}  ·  TP3 ${summary.tp3Hits}  ·  All TP ${summary.tpHitsAny}  ·  SL ${summary.slHits}`,
  ];
}

/** Plain text (fallback when PNG export fails). */
export function dailyReportCaption(summary: TelegramDailySummary, symbol: string): string {
  return captionLines(summary, symbol).join('\n');
}

/** Telegram HTML caption for sendPhoto. */
export function dailyReportCaptionHtml(summary: TelegramDailySummary, symbol: string): string {
  const wl = `${summary.wins}/${summary.losses}`;
  const pts = summary.grossPoints > 0 ? `+${summary.grossPoints}` : String(summary.grossPoints);
  const pf = summary.profitFactor === null ? '—' : summary.profitFactor.toFixed(2);
  const esc = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [
    `📊 <b>Daily alert report</b> · ${summary.dayKey} (IST)`,
    '',
    `<b>${esc(symbol)}</b>`,
    `Signals <b>${summary.signals}</b>  ·  W/L <b>${wl}</b>  ·  Pts <b>${pts}</b>`,
    `Win rate <b>${summary.winRate.toFixed(1)}%</b>  ·  PF <b>${pf}</b>`,
    `TP1 <b>${summary.tp1Hits}</b>  ·  TP2 <b>${summary.tp2Hits}</b>  ·  TP3 <b>${summary.tp3Hits}</b>  ·  All TP <b>${summary.tpHitsAny}</b>  ·  SL <b>${summary.slHits}</b>`,
  ].join('\n');
}
