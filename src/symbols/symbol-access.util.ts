/**
 * Symbol enable/disable rules.
 *
 * The owner keeps one master list; each customer can switch off symbols the owner enabled.
 * Broker names often carry a suffix or prefix (XAUUSDm, XAUUSD.r, #XAUUSD, GOLD), so a typed
 * symbol is matched to the master-list entry it belongs to. A symbol that matches no entry is
 * allowed: free-text symbols stay possible, and the owner can add one to the list to control it.
 */

export type SymbolListEntry = { symbol: string; enabled: boolean };

export const SYMBOL_PATTERN = /^[A-Za-z0-9._#-]{1,32}$/;

/** First-run master list: only XAUUSD is on. */
export const DEFAULT_SYMBOL_LIST: readonly SymbolListEntry[] = [
  { symbol: 'XAUUSD', enabled: true },
  { symbol: 'XAGUSD', enabled: false },
  { symbol: 'EURUSD', enabled: false },
  { symbol: 'GBPUSD', enabled: false },
  { symbol: 'USDJPY', enabled: false },
  { symbol: 'BTCUSD', enabled: false },
  { symbol: 'AUDUSD', enabled: false },
  { symbol: 'USDCAD', enabled: false },
  { symbol: 'USDCHF', enabled: false },
  { symbol: 'NZDUSD', enabled: false },
  { symbol: 'US30', enabled: false },
  { symbol: 'NAS100', enabled: false },
  { symbol: 'ETHUSD', enabled: false },
];

const ALIASES: ReadonlyArray<[prefix: string, symbol: string]> = [
  ['GOLD', 'XAUUSD'],
  ['SILVER', 'XAGUSD'],
];

/** Upper-case, letters and digits only: "xauusd.r" and "#XAUUSD" both become "XAUUSD". */
export function symbolKey(symbol: string): string {
  return symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Clean a symbol for storage, or null when it is not a valid symbol name. */
export function normalizeListSymbol(symbol: string): string | null {
  const trimmed = symbol.trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(trimmed) || symbolKey(trimmed).length === 0) return null;
  return trimmed;
}

/**
 * The master-list entry a typed symbol belongs to, or null when none matches.
 * Exact key first, then the longest entry the typed key starts with, then aliases (GOLD → XAUUSD).
 */
export function matchListedSymbol<T extends SymbolListEntry>(input: string, list: readonly T[]): T | null {
  const key = symbolKey(input);
  if (!key) return null;
  let best: T | null = null;
  let bestLength = 0;
  for (const entry of list) {
    const entryKey = symbolKey(entry.symbol);
    if (!entryKey) continue;
    if (entryKey === key) return entry;
    if (key.startsWith(entryKey) && entryKey.length > bestLength) {
      best = entry;
      bestLength = entryKey.length;
    }
  }
  if (best) return best;
  for (const [prefix, target] of ALIASES) {
    if (key.startsWith(prefix)) {
      return list.find((entry) => symbolKey(entry.symbol) === target) ?? null;
    }
  }
  return null;
}

export type SymbolAccessView = {
  symbol: string;
  /** Turned on in the owner's master list. */
  ownerEnabled: boolean;
  /** On for this user: owner enabled it and the user has not switched it off. */
  enabled: boolean;
};

export function userSymbolView(list: readonly SymbolListEntry[], userDisabled: readonly string[]): SymbolAccessView[] {
  const off = new Set(userDisabled.map(symbolKey));
  return list.map((entry) => ({
    symbol: entry.symbol,
    ownerEnabled: entry.enabled,
    enabled: entry.enabled && !off.has(symbolKey(entry.symbol)),
  }));
}

/** Why a new trade on this symbol is refused for this user, or null when it is allowed. */
export function symbolBlockReason(
  input: string,
  list: readonly SymbolListEntry[],
  userDisabled: readonly string[],
): string | null {
  const entry = matchListedSymbol(input, list);
  if (!entry) return null;
  if (!entry.enabled) {
    return `${entry.symbol} is disabled by the platform owner. No order was sent.`;
  }
  const off = new Set(userDisabled.map(symbolKey));
  if (off.has(symbolKey(entry.symbol))) {
    return `${entry.symbol} is turned off in your symbol settings. Turn it on under Settings → My symbols. No order was sent.`;
  }
  return null;
}

/** True for a refusal written by symbolBlockReason (also when a longer message contains it). */
export function isSymbolBlockMessage(message: string): boolean {
  return /is disabled by the platform owner\. No order|is turned off in your symbol settings\./.test(message);
}

/**
 * Validate and clean an owner master list: valid names, no duplicates (by key), at most 200.
 * Returns an error message instead of a list when the input is not acceptable.
 */
export function cleanOwnerList(input: readonly SymbolListEntry[]): SymbolListEntry[] | string {
  if (input.length > 200) return 'At most 200 symbols can be listed.';
  const seen = new Set<string>();
  const out: SymbolListEntry[] = [];
  for (const row of input) {
    const symbol = normalizeListSymbol(row.symbol);
    if (!symbol) return `"${row.symbol}" is not a valid symbol name.`;
    const key = symbolKey(symbol);
    if (seen.has(key)) return `${symbol} is listed twice.`;
    seen.add(key);
    out.push({ symbol, enabled: row.enabled === true });
  }
  return out;
}
