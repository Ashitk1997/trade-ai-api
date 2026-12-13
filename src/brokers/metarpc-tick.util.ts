/** MT5 last-tick unknown / bridge busy while a history job runs. */
export function isMetaRpcTickUnavailableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /4304|ErrMarketLasttimeUnknown|MQL5_SIDE_ERROR|SymbolInfoTick|no ticks|TERMINAL_SCRIPT_NOT_POLLING/i.test(msg);
}

/** Broker history still syncing or unknown symbol name on the terminal. */
export function isMetaRpcHistoryNotReadyError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /HistoryNotReady|still downloading from the broker|ErrMarketUnknownSymbol|History for .* is still downloading/i.test(msg);
}

export function isMetaRpcUnknownSymbolError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /ErrMarketUnknownSymbol|unknown symbol/i.test(msg);
}

/** Bridge EA offline, terminal API unreachable, or MetaRPC command timeouts. */
export function isMetaRpcTerminalBridgeError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /TERMINAL_SCRIPT_NOT_POLLING|TERMINAL_API_NOT_RESPONDING|COMMAND_TIMEOUT|state:\s*Unreachable|terminal is busy|MetaRPC request failed or timed out|price history timed out/i.test(
    msg,
  );
}

function preciousMetalFamily(symbol: string): 'gold' | 'silver' | null {
  const base = symbol.trim().toUpperCase().replace(/\.(ECN|PRO|RAW|STD|CASH|I|A)$/i, '').replace(/M$/i, '');
  if (/^XAG|SILVER/.test(base)) return 'silver';
  if (/^XAU|^GOLD/.test(base)) return 'gold';
  return null;
}

/** True when MetaRPC tick symbol matches the position symbol (aliases included). */
export function tickSymbolMatches(requested: string, tickSymbol?: string): boolean {
  if (!tickSymbol?.trim()) return true;
  const got = tickSymbol.trim().toUpperCase();
  const candidates = symbolTickCandidates(requested).map((row) => row.toUpperCase());
  if (!candidates.includes(got)) return false;
  const reqFamily = preciousMetalFamily(requested);
  const gotFamily = preciousMetalFamily(tickSymbol);
  if (reqFamily && gotFamily && reqFamily !== gotFamily) return false;
  return true;
}

/** OnSymbolTick `symbolNames` — comma-separated aliases for broker suffixes (XAUUSDm, etc.). */
export function symbolNamesForMrpcTick(symbol: string, maxNames = 8): string {
  const names = symbolTickCandidates(symbol);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const key = name.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= maxNames) break;
  }
  return out.join(',');
}

export function symbolTickCandidates(symbol: string): string[] {
  const trimmed = symbol.trim();
  const upper = trimmed.toUpperCase();
  const base = upper.replace(/\.(ECN|PRO|RAW|STD|CASH|I|A)$/i, '').replace(/M$/i, '');
  const out = new Set<string>([trimmed, upper, base, `${base}m`, `${base}.m`, `${base}.cash`, `${base}Cash`]);

  if (/^XAU|^GOLD/.test(base) && !/^XAG|SILVER/.test(base)) {
    for (const row of ['XAUUSD', 'XAUUSDm', 'XAUUSD.i', 'GOLD', 'GOLDm', 'GOLD.i']) out.add(row);
  }
  if (/^XAG|SILVER/.test(base)) {
    for (const row of ['XAGUSD', 'XAGUSDm', 'XAGUSD.i', 'SILVER', 'SILVERm']) out.add(row);
  }
  if (/^US30|DJ30|DOW|WS30/.test(base)) {
    for (const row of ['US30', 'US30.cash', 'US30Cash', 'DJ30', 'DJ30.cash', 'WS30', 'US30.i']) out.add(row);
  }
  if (/^US500|SP500|SPX/.test(base)) {
    for (const row of ['US500', 'US500.cash', 'SP500', 'SPX500', 'US500.i']) out.add(row);
  }
  if (/^USTEC|US100|NAS100|NDX|USTECH/.test(base)) {
    for (const row of ['USTEC', 'USTEC.cash', 'NAS100', 'US100.cash', 'NDX100', 'US100']) out.add(row);
  }
  if (/^EURUSD/.test(base)) {
    for (const row of ['EURUSD', 'EURUSDm', 'EURUSD.i', 'EURUSD.raw']) out.add(row);
  }
  if (/^GBPUSD/.test(base)) {
    for (const row of ['GBPUSD', 'GBPUSDm', 'GBPUSD.i']) out.add(row);
  }

  return [...out].filter((row) => row.length > 0);
}
