import { telegramChatIdAliases, telegramChatIdsMatch } from './telegram-chat-id.util';
import type { TelegramIngestedSignal } from './schemas/telegram-ingested-signal.schema';
import type { StandardizedTelegramSignal } from './telegram-group-signal.types';

export function expandTelegramGroupIds(chatIds: string[]): string[] {
  const set = new Set<string>();
  for (const id of chatIds) {
    for (const alias of telegramChatIdAliases(id.trim())) {
      if (alias) set.add(alias);
    }
  }
  return [...set];
}

export function telegramMessageTimestampFilter(from: Date, toExclusive: Date): {
  'payload.source.messageTimestamp': { $gte: number; $lt: number };
} {
  return {
    'payload.source.messageTimestamp': {
      $gte: Math.floor(from.getTime() / 1000),
      $lt: Math.floor(toExclusive.getTime() / 1000),
    },
  };
}

/** Match rows saved in range (import time) or whose Telegram message falls in range. */
export function signalDateRangeFilter(from: Date, toExclusive: Date): {
  $or: Array<
    | { createdAt: { $gte: Date; $lt: Date } }
    | ReturnType<typeof telegramMessageTimestampFilter>
  >;
} {
  return {
    $or: [
      { createdAt: { $gte: from, $lt: toExclusive } },
      telegramMessageTimestampFilter(from, toExclusive),
    ],
  };
}

export function normalizeTelegramGroupLabel(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\uFE0F]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function telegramGroupLabelsMatch(a: string, b: string): boolean {
  const na = normalizeTelegramGroupLabel(a);
  const nb = normalizeTelegramGroupLabel(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  return na.includes(nb) || nb.includes(na);
}

export function buildTelegramGroupExportMatch(chatIds: string[], titles: string[]): {
  $or: Array<Record<string, unknown>>;
} {
  const keys = expandTelegramGroupIds(chatIds);
  const or: Array<Record<string, unknown>> = [
    { groupId: { $in: keys } },
    { 'payload.source.groupId': { $in: keys } },
  ];
  const cleanTitles = [...new Set(titles.map((t) => t.trim()).filter(Boolean))];
  for (const title of cleanTitles) {
    or.push({ 'payload.source.groupName': title });
    const core = normalizeTelegramGroupLabel(title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (core.length >= 4) {
      or.push({ 'payload.source.groupName': { $regex: core, $options: 'i' } });
    }
  }
  return { $or: or };
}

export function signalBelongsToExportGroup(
  row: Pick<TelegramIngestedSignal, 'groupId' | 'payload'>,
  group: { chatId: string; title: string },
): boolean {
  const payload = row.payload as StandardizedTelegramSignal | undefined;
  if (telegramChatIdsMatch(String(row.groupId ?? ''), group.chatId)) return true;
  const srcId = payload?.source?.groupId;
  if (srcId && telegramChatIdsMatch(String(srcId), group.chatId)) return true;
  const srcName = payload?.source?.groupName?.trim() ?? '';
  const wantTitle = group.title?.trim() ?? '';
  if (srcName && wantTitle && telegramGroupLabelsMatch(srcName, wantTitle)) return true;
  return false;
}

export function resolveSignalIstDate(doc: {
  createdAt?: Date;
  payload?: { source?: { messageTimestamp?: number } };
}): Date | undefined {
  const ts = doc.payload?.source?.messageTimestamp;
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
    return new Date(ts * 1000);
  }
  return doc.createdAt;
}