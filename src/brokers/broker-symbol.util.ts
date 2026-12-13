/**
 * Broker-specific symbol names. Signals use canonical names (XAUUSD); brokers differ
 * (XAUUSDm, XAUUSD.r, GOLD). Mapping is opt-in per broker account and idempotent:
 * a name that is already a broker name is returned unchanged.
 */
export type BrokerSymbolConfig = {
  /** Explicit canonical → broker names, e.g. { XAUUSD: 'GOLD' }. Keys are matched case-insensitively. */
  symbolMap?: Record<string, string> | null;
  /** Appended to canonical names without an explicit mapping, e.g. 'm' or '.r'. */
  symbolSuffix?: string | null;
};

const SYMBOL_PATTERN = /^[A-Za-z0-9._#+\-]{1,32}$/;
const SUFFIX_PATTERN = /^[A-Za-z0-9._#+\-]{1,8}$/;
export const MAX_SYMBOL_MAP_ENTRIES = 100;

export function resolveBrokerSymbol(canonical: string, config: BrokerSymbolConfig | undefined | null): string {
  const symbol = canonical.trim();
  if (!symbol || !config) return symbol;
  const map = normalizedEntries(config.symbolMap);
  const upper = symbol.toUpperCase();

  const mapped = map.find(([from]) => from === upper);
  if (mapped) return mapped[1];
  // Already a broker name from the map (e.g. caller passed 'GOLD'): leave it.
  if (map.some(([, to]) => to.toUpperCase() === upper)) return symbol;

  const suffix = config.symbolSuffix?.trim();
  if (suffix && !upper.endsWith(suffix.toUpperCase())) return `${symbol}${suffix}`;
  return symbol;
}

/** Validate and normalise user input. Throws with a readable message. */
export function normalizeBrokerSymbolConfig(input: BrokerSymbolConfig): {
  symbolMap: Record<string, string>;
  symbolSuffix: string | undefined;
} {
  const symbolMap: Record<string, string> = {};
  const entries = Object.entries(input.symbolMap ?? {});
  if (entries.length > MAX_SYMBOL_MAP_ENTRIES) {
    throw new Error(`Symbol map can hold at most ${MAX_SYMBOL_MAP_ENTRIES} entries.`);
  }
  for (const [rawFrom, rawTo] of entries) {
    const from = String(rawFrom).trim().toUpperCase();
    const to = String(rawTo ?? '').trim();
    if (!SYMBOL_PATTERN.test(from) || !SYMBOL_PATTERN.test(to)) {
      throw new Error(`Invalid symbol mapping "${rawFrom}" → "${rawTo}".`);
    }
    symbolMap[from] = to;
  }
  const suffix = input.symbolSuffix?.trim();
  if (suffix && !SUFFIX_PATTERN.test(suffix)) {
    throw new Error('Symbol suffix may contain letters, digits and . _ # + - (max 8).');
  }
  return { symbolMap, symbolSuffix: suffix || undefined };
}

/** Does a broker position/order symbol belong to this canonical signal symbol? */
export function brokerSymbolMatches(
  brokerSymbol: string,
  canonical: string,
  config: BrokerSymbolConfig | undefined | null,
): boolean {
  const actual = brokerSymbol.trim().toUpperCase();
  return actual === canonical.trim().toUpperCase()
    || actual === resolveBrokerSymbol(canonical, config).toUpperCase();
}

function normalizedEntries(map: Record<string, string> | null | undefined): Array<[string, string]> {
  if (!map) return [];
  return Object.entries(map)
    .filter(([, to]) => typeof to === 'string' && to.trim())
    .map(([from, to]) => [from.trim().toUpperCase(), to.trim()]);
}
