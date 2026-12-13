/** Match GramJS message chat id with stored peer id from getPeerId(..., true). */
export function telegramChatIdAliases(chatId: string): string[] {
  const keys = new Set<string>();
  const raw = chatId.trim();
  if (!raw) return [];
  keys.add(raw);
  if (raw.startsWith('-100')) keys.add(raw.slice(4));
  if (raw.startsWith('-')) keys.add(raw.slice(1));
  if (!raw.startsWith('-')) {
    keys.add(`-${raw}`);
    keys.add(`-100${raw}`);
  }
  return [...keys];
}

export function telegramChatIdsMatch(a: string, b: string): boolean {
  const setA = new Set(telegramChatIdAliases(a));
  return telegramChatIdAliases(b).some((key) => setA.has(key));
}

export function normalizeTelegramGroupTitleKey(title: string): string {
  return title
    .replace(/\s*\(channel\)\s*$/i, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export type TelegramGroupListRow = {
  chatId: string;
  title: string;
  enabled: boolean;
  isOwnGroup?: boolean;
  historyImportLimit?: number;
};

function preferTelegramGroupRow(a: TelegramGroupListRow, b: TelegramGroupListRow): TelegramGroupListRow {
  const score = (row: TelegramGroupListRow) => {
    let s = 0;
    if (row.chatId.startsWith('-100')) s += 8;
    else if (row.chatId.startsWith('-')) s += 2;
    if (row.enabled) s += 4;
    if (row.isOwnGroup) s += 1;
    return s;
  };
  const left = { ...a, chatId: canonicalTelegramStorageChatId(a.chatId) };
  const right = { ...b, chatId: canonicalTelegramStorageChatId(b.chatId) };
  return score(left) >= score(right) ? left : right;
}

/** Merge aliases of the same chat without merging different chats by title. */
export function dedupeTelegramGroupListRows<T extends TelegramGroupListRow>(rows: T[]): T[] {
  const byCanon = new Map<string, T>();
  for (const row of rows) {
    const key = canonicalTelegramStorageChatId(row.chatId);
    const prev = byCanon.get(key);
    const next = { ...row, chatId: key } as T;
    byCanon.set(key, prev ? (preferTelegramGroupRow(prev, next) as T) : next);
  }
  return [...byCanon.values()].sort((a, b) => a.title.localeCompare(b.title));
}

/** One id per chat for DB storage (prefer -100… supergroup form). */
export function canonicalTelegramStorageChatId(chatId: string): string {
  const aliases = telegramChatIdAliases(chatId);
  const supergroup = aliases.find((alias) => alias.startsWith('-100'));
  if (supergroup) return supergroup;
  const negative = aliases.find((alias) => alias.startsWith('-'));
  if (negative) return negative;
  return chatId.trim();
}

/** Canonical chat id for Telegram Bot API sendMessage (supergroups use -100…). */
export function telegramBotCanonicalChatId(chatId: string, serverDefault = ''): string {
  const raw = chatId.trim();
  if (!raw) return (serverDefault ?? '').trim();
  const def = (serverDefault ?? '').trim();
  if (def && telegramChatIdsMatch(raw, def)) return def.startsWith('-100') ? def : raw;
  const aliases = telegramChatIdAliases(raw);
  const supergroup = aliases.find((alias) => alias.startsWith('-100'));
  return supergroup ?? raw;
}

export function mergeTelegramChatIdForSave(
  input: string | undefined,
  previous: string | undefined,
  serverDefault: string,
): { set?: string; unset?: boolean } {
  if (input !== undefined) {
    const trimmed = input.trim();
    if (!trimmed) return { unset: true };
    return { set: telegramBotCanonicalChatId(trimmed, serverDefault) };
  }
  if (previous?.trim()) {
    return { set: telegramBotCanonicalChatId(previous.trim(), serverDefault) };
  }
  return {};
}