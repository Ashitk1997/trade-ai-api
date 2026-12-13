import { MetaRpcSymbolSpec, MetaRpcSymbolTick } from './metarpc.types';

/** When MetaRPC omits lot fields, use broker tick + standard metal/FX defaults so paper risk and UI still work. */
export function buildFallbackSymbolSpec(symbol: string, tick: Pick<MetaRpcSymbolTick, 'bid' | 'ask'>): MetaRpcSymbolSpec | undefined {
  const key = symbol.trim().toUpperCase();
  const defaults =
    key.includes('XAU') || key.includes('GOLD')
      ? { point: 0.01, tickSize: 0.01, tickValue: 1, contractSize: 100, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01, profitCurrency: 'USD' }
      : key.includes('XAG') || key.includes('SILVER')
        ? { point: 0.001, tickSize: 0.001, tickValue: 5, contractSize: 5000, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01, profitCurrency: 'USD' }
        : key.length === 6 && /^[A-Z]{6}$/.test(key)
          ? { point: 0.00001, tickSize: 0.00001, tickValue: 1, contractSize: 100_000, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01, profitCurrency: 'USD' }
          : undefined;
  if (!defaults) return undefined;
  if (!(tick.bid > 0) || !(tick.ask > tick.bid)) return undefined;
  return {
    symbol: key,
    point: defaults.point,
    tickSize: defaults.tickSize,
    tickValue: defaults.tickValue,
    contractSize: defaults.contractSize,
    volumeMin: defaults.volumeMin,
    volumeMax: defaults.volumeMax,
    volumeStep: defaults.volumeStep,
    bid: tick.bid,
    ask: tick.ask,
    profitCurrency: defaults.profitCurrency,
    source: 'fallback',
  };
}

export function parseSymbolSpecification(requestedSymbol: string, payload: unknown): MetaRpcSymbolSpec | undefined {
  const row = pickSymbolRow(requestedSymbol, payload);
  if (!row) return undefined;
  const point = readNumber(row, ['point', 'Point']);
  const tickSize = readNumber(row, ['tradeTickSize', 'TradeTickSize', 'tickSize', 'TickSize']) || point;
  const tickValue = readNumber(row, ['tradeTickValue', 'TradeTickValue', 'tickValue', 'TickValue']);
  const contractSize = readNumber(row, ['tradeContractSize', 'TradeContractSize', 'contractSize', 'ContractSize']);
  let volumeMin = readNumber(row, ['volumeMin', 'VolumeMin', 'minVolume', 'MinVolume']);
  let volumeMax = readNumber(row, ['volumeMax', 'VolumeMax', 'maxVolume', 'MaxVolume']);
  let volumeStep = readNumber(row, ['volumeStep', 'VolumeStep']);
  const digits = readNumber(row, ['digits', 'Digits']);
  const resolvedPoint = point > 0 ? point : digits > 0 ? 10 ** -digits : 0;
  const resolvedTickSize = tickSize > 0 ? tickSize : resolvedPoint;
  let resolvedTickValue = tickValue;
  let resolvedContract = contractSize;
  const key = requestedSymbol.trim().toUpperCase();
  if (key.includes('XAU') || key.includes('GOLD')) {
    if (!(resolvedContract > 0)) resolvedContract = 100;
    if (!(resolvedTickValue > 0)) resolvedTickValue = 1;
    if (!(volumeMin > 0)) volumeMin = 0.01;
    if (!(volumeStep > 0)) volumeStep = 0.01;
    if (!(volumeMax >= volumeMin)) volumeMax = 100;
  }
  if (!(resolvedPoint > 0) || !(resolvedTickSize > 0) || !(resolvedTickValue > 0) || !(resolvedContract > 0)) return undefined;
  if (!(volumeMin > 0) || !(volumeMax >= volumeMin) || !(volumeStep > 0)) return undefined;
  const bid = readOptionalNumber(row, ['bid', 'Bid']);
  const ask = readOptionalNumber(row, ['ask', 'Ask']);
  const spread = readOptionalNumber(row, ['spread', 'Spread']);
  const profitCurrency = readText(row, ['currencyProfit', 'CurrencyProfit', 'currency', 'Currency']);
  const symbol = readText(row, ['name', 'Name', 'symbol', 'Symbol']) || requestedSymbol;
  return {
    symbol,
    point: resolvedPoint,
    tickSize: resolvedTickSize,
    tickValue: resolvedTickValue,
    contractSize: resolvedContract,
    volumeMin,
    volumeMax,
    volumeStep,
    bid,
    ask,
    spreadPoints: spread,
    profitCurrency,
    source: 'broker',
  };
}

function pickSymbolRow(requestedSymbol: string, payload: unknown): Record<string, unknown> | undefined {
  const rows = collectRows(payload);
  if (rows.length === 0) return undefined;
  const wanted = requestedSymbol.trim().toUpperCase();
  return rows.find((row) => {
    const name = readText(row, ['name', 'Name', 'symbol', 'Symbol']);
    return name?.toUpperCase() === wanted;
  }) ?? rows[0];
}

function collectRows(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) return [];
  for (const key of ['symbols', 'symbolParams', 'items', 'result']) {
    const value = payload[key];
    if (Array.isArray(value)) return value.filter(isRecord);
  }
  return [payload];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNumber(row: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const value = Number(row[key]);
    if (Number.isFinite(value)) return value;
  }
  return 0;
}

function readOptionalNumber(row: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    if (row[key] === undefined || row[key] === null || row[key] === '') continue;
    const value = Number(row[key]);
    if (Number.isFinite(value)) return value;
  }
  return undefined;
}

function readText(row: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    if (typeof row[key] === 'string' && row[key].trim()) return row[key].trim();
  }
  return undefined;
}
