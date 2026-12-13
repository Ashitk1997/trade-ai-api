import ExcelJS from 'exceljs';
import { parseTelegramGroupSignal } from './parse-telegram-group-signal.util';
import { TelegramIngestedSignal } from './schemas/telegram-ingested-signal.schema';
import { signalBelongsToExportGroup } from './telegram-signal-query.util';
import type { StandardizedTelegramSignal, TelegramIngestKind } from './telegram-group-signal.types';
import { resolveSignalIstDate } from './telegram-signal-query.util';
import { resolveSignalEntryPrice } from './telegram-signal-order.util';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const HEADERS = [
  'callAt',
  'symbol',
  'side',
  'entry',
  'sl',
  'tp1',
  'tp2',
  'tp3',
  'timeframe',
  'notes',
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatIstCallAt(d: Date | undefined): string {
  if (!d || Number.isNaN(d.getTime())) return '';
  const t = d.getTime() + IST_OFFSET_MS;
  const x = new Date(t);
  return `${x.getUTCFullYear()}-${pad2(x.getUTCMonth() + 1)}-${pad2(x.getUTCDate())} ${pad2(x.getUTCHours())}:${pad2(x.getUTCMinutes())}:${pad2(x.getUTCSeconds())}`;
}

function sortedTargets(signal: StandardizedTelegramSignal): number[] {
  const ordered = [...(signal.targets ?? [])].sort((a, b) => a.target - b.target);
  const slots = [0, 0, 0];
  for (const row of ordered) {
    const idx = row.target - 1;
    if (idx >= 0 && idx < 3 && Number.isFinite(row.price)) {
      slots[idx] = row.price;
    }
  }
  if (slots[0] === 0 && ordered[0]) slots[0] = ordered[0].price;
  if (slots[1] === 0 && ordered[1]) slots[1] = ordered[1].price;
  if (slots[2] === 0 && ordered[2]) slots[2] = ordered[2].price;
  return slots;
}

/** Same parse path as live ingest / MT5 auto-trade order placement. */
export function resolveExportSignal(
  doc: TelegramIngestedSignal & { createdAt?: Date },
): { signal: StandardizedTelegramSignal; fromParser: boolean } {
  const payload = doc.payload as StandardizedTelegramSignal | undefined;
  const raw = (doc.rawMessage ?? payload?.rawMessage ?? '').trim();
  const messageId = doc.messageId ?? payload?.source?.messageId ?? 0;
  const groupName = payload?.source?.groupName ?? '';
  const senderId = payload?.source?.senderId ?? 'export';
  const messageTimestamp =
    payload?.source?.messageTimestamp
    ?? (doc.createdAt ? Math.floor(doc.createdAt.getTime() / 1000) : Math.floor(Date.now() / 1000));
  const ingestKind: TelegramIngestKind = doc.ingestKind ?? payload?.ingestKind ?? 'live';

  if (raw && messageId > 0) {
    const parsed = parseTelegramGroupSignal({
      text: raw,
      groupId: doc.groupId,
      groupName,
      messageId,
      senderId,
      messageTimestamp,
      ingestKind,
    });
    if (!('rejected' in parsed)) {
      return { signal: parsed, fromParser: true };
    }
  }

  if (payload?.symbol && payload.direction) {
    return { signal: payload, fromParser: false };
  }

  return {
    signal: {
    symbol: payload?.symbol ?? 'UNKNOWN',
    direction: payload?.direction ?? 'BUY',
    entry: payload?.entry ?? { type: 'FIXED', price: null, low: null, high: null },
    targets: payload?.targets ?? [],
    stopLoss: payload?.stopLoss ?? 0,
    source: payload?.source ?? {
      type: 'TELEGRAM',
      groupId: doc.groupId,
      groupName,
      messageId,
      senderId,
      messageTimestamp,
    },
    status: payload?.status ?? doc.status ?? 'REJECTED',
    rawMessage: raw,
    ingestKind,
    rejectReason: doc.rejectReason ?? payload?.rejectReason,
    },
    fromParser: false,
  };
}

/** Entry column matches TG auto-trade; slash format uses integer before `/` (e.g. 3678/83 → 3678). */
function formatEntryForExport(signal: StandardizedTelegramSignal): string {
  if (signal.entry?.type === 'MARKET') return 'MARKET';
  if (signal.entry?.type === 'FIXED' && signal.entry.price != null && Number.isFinite(signal.entry.price)) {
    const n = signal.entry.price;
    return Number.isInteger(n) ? String(n) : String(n);
  }
  const planned = resolveSignalEntryPrice(signal);
  if (planned != null && Number.isFinite(planned)) return String(planned);
  if (signal.entry?.type === 'ZONE') {
    const low = signal.entry.low;
    const high = signal.entry.high;
    if (low != null && high != null) return `${low}-${high}`;
  }
  if (signal.entry?.price != null && Number.isFinite(signal.entry.price)) {
    return String(signal.entry.price);
  }
  return '';
}

const TIMEFRAME_RE =
  /\b(?:M\s*[1-59]|M\s*1[0-5]|M\s*30|H\s*1|H\s*4|D\s*1|W\s*1)\b|\b(?:1m|5m|15m|30m|1h|4h|1d)\b/gi;

function extractTimeframeFromText(text: string): string {
  const raw = text.trim();
  if (!raw) return '';
  const m = raw.match(
    /\b(?:time\s*frame|timeframe|tf)\s*[:=\-]?\s*([MHDW]\s*\d{1,2}|1m|5m|15m|30m|1h|4h|1d)\b/i,
  );
  if (m?.[1]) return m[1].replace(/\s+/g, '').toUpperCase();
  const hits = [...raw.matchAll(TIMEFRAME_RE)].map((x) => x[0].replace(/\s+/g, '').toUpperCase());
  return hits[0] ?? '';
}

function dashOr(value: string): string {
  return value.trim() ? value.trim() : '-';
}

function buildNotes(
  doc: TelegramIngestedSignal & { createdAt?: Date },
  signal: StandardizedTelegramSignal,
  fromParser: boolean,
): string {
  const status = doc.status ?? signal.status;
  if (
    fromParser
    && (status === 'NOTIFIED' || status === 'RECEIVED')
    && !doc.rejectReason
    && !doc.tradeExecutionError
  ) {
    return '-';
  }
  const parts: string[] = [];
  if (status && status !== 'NOTIFIED' && status !== 'RECEIVED') {
    parts.push(`status=${status}`);
  }
  const reject = doc.rejectReason ?? signal.rejectReason;
  if (reject?.trim()) parts.push(reject.trim());
  if (doc.tradeExecutionError?.trim()) parts.push(doc.tradeExecutionError.trim());
  if (!fromParser) parts.push('parse=stored-only');
  return parts.length ? parts.join(' | ') : '-';
}

function rowValues(
  doc: TelegramIngestedSignal & { createdAt?: Date },
): (string | number)[] {
  const raw = doc.rawMessage ?? (doc.payload as StandardizedTelegramSignal)?.rawMessage ?? '';
  const { signal, fromParser } = resolveExportSignal(doc);
  const [tp1, tp2, tp3] = sortedTargets(signal);
  const entry = formatEntryForExport(signal);
  return [
    formatIstCallAt(resolveSignalIstDate(doc)),
    signal.symbol ?? '',
    signal.direction ?? '',
    dashOr(entry),
    signal.stopLoss != null && signal.stopLoss > 0 ? String(signal.stopLoss) : '-',
    tp1 > 0 ? String(tp1) : '-',
    tp2 > 0 ? String(tp2) : '-',
    tp3 > 0 ? String(tp3) : '-',
    dashOr(extractTimeframeFromText(raw)),
    buildNotes(doc, signal, fromParser),
  ];
}

export function sanitizeExcelSheetName(raw: string, used: Set<string>): string {
  const base = raw
    .replace(/[\[\]:*?/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31) || 'Sheet';
  let name = base;
  let n = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` (${n})`;
    name = `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
    n += 1;
  }
  used.add(name.toLowerCase());
  return name;
}

const COLUMN_WIDTHS: Record<(typeof HEADERS)[number], number> = {
  callAt: 20,
  symbol: 12,
  side: 8,
  entry: 14,
  sl: 10,
  tp1: 10,
  tp2: 10,
  tp3: 10,
  timeframe: 10,
  notes: 52,
};

export async function buildTelegramSignalsXlsx(input: {
  groups: Array<{ chatId: string; title: string }>;
  rows: Array<TelegramIngestedSignal & { createdAt?: Date }>;
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'TradeAIPro';
  workbook.created = new Date();
  const usedNames = new Set<string>();

  const singleGroup = input.groups.length === 1;
  for (const group of input.groups) {
    const sheetRows = singleGroup
      ? input.rows
      : input.rows.filter((row) => signalBelongsToExportGroup(row, group));
    const ws = workbook.addWorksheet(sanitizeExcelSheetName(group.title, usedNames));
    ws.addRow([...HEADERS]);
    const header = ws.getRow(1);
    header.font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const doc of sheetRows) {
      ws.addRow(rowValues(doc));
    }
    HEADERS.forEach((h, idx) => {
      ws.getColumn(idx + 1).width = COLUMN_WIDTHS[h];
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}