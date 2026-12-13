import { MetaRpcSymbolSpec } from '../../brokers/metarpc.types';

export type PipBrokerConfig = Record<string, number>;

const DEFAULT_PIP_SIZES: PipBrokerConfig = {
  XAUUSD: 0.1,
  BTCUSD: 1,
  EURUSD: 0.0001,
  GBPUSD: 0.0001,
  USDJPY: 0.01,
};

/**
 * Canonical key for pip and price-digit rules, so broker names behave like the base symbol:
 * XAUUSDm, XAUUSD.r and GOLD → XAUUSD; BTCUSD.x → BTCUSD. Other names are returned upper-cased.
 */
export function pipRuleKey(symbol: string): string {
  const key = symbol.trim().toUpperCase();
  if (key.includes('XAU') || key.includes('GOLD')) return 'XAUUSD';
  if (key.includes('BTC')) return 'BTCUSD';
  return key;
}

/**
 * Pip grid: XAUUSD = 1st decimal (0.1); JPY pairs = 2nd decimal (0.01); all else = 4th decimal (0.0001).
 */
export function getPipSize(
  symbol: string,
  broker?: string,
  override?: number,
  _spec?: MetaRpcSymbolSpec,
): number {
  if (override !== undefined && override > 0) return override;
  const raw = symbol.trim().toUpperCase();
  const key = pipRuleKey(symbol);
  const brokerKey = broker?.trim().toUpperCase();
  if (brokerKey && DEFAULT_PIP_SIZES[`${brokerKey}:${raw}`]) {
    return DEFAULT_PIP_SIZES[`${brokerKey}:${raw}`];
  }
  if (brokerKey && DEFAULT_PIP_SIZES[`${brokerKey}:${key}`]) {
    return DEFAULT_PIP_SIZES[`${brokerKey}:${key}`];
  }
  if (DEFAULT_PIP_SIZES[key]) return DEFAULT_PIP_SIZES[key];
  if (key === 'XAUUSD') return 0.1;
  if (key.includes('JPY')) return 0.01;
  return 0.0001;
}

/** Broker-style quote decimals (independent of pip digit). */
export function priceDisplayDigits(symbol: string): number {
  const key = pipRuleKey(symbol);
  if (key === 'XAUUSD' || key === 'BTCUSD') return 2;
  if (key.includes('JPY')) return 3;
  return 5;
}

/** @deprecated Use priceDisplayDigits */
export function priceDigits(symbol: string): number {
  return priceDisplayDigits(symbol);
}

export function calculatePipDistance(symbol: string, pips: number, pipSize?: number): number {
  const pip = pipSize ?? getPipSize(symbol);
  return pips * pip;
}

export function priceDifferenceToPips(symbol: string, difference: number, pipSize?: number): number {
  const pip = pipSize ?? getPipSize(symbol);
  if (!(pip > 0) || !Number.isFinite(difference)) return 0;
  return difference / pip;
}

export function formatPrice(symbol: string, price: number): number {
  const digits = priceDisplayDigits(symbol);
  const factor = 10 ** digits;
  return Math.round(price * factor) / factor;
}

export function formatPriceString(symbol: string, value: number): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toFixed(priceDisplayDigits(symbol));
}

export function pipRuleCaption(symbol?: string): string {
  if (symbol?.trim()) {
    const key = symbol.trim().toUpperCase();
    const pip = getPipSize(key);
    return `1 pip = ${pip} price on ${key}`;
  }
  return 'XAUUSD: 1 pip = 0.1 · JPY pairs: 1 pip = 0.01 · other symbols: 1 pip = 0.0001';
}

export function slBufferPipsForTimeframeMinutes(tf: string): number {
  const below30 = tf === '1M' || tf === '5M' || tf === '15M';
  return below30 ? 10 : 20;
}

export function buyStopLossPrice(
  symbol: string,
  patternLow: number,
  timeframe: string,
  pipSize: number,
  extraBufferPrice = 0,
): { stopLoss: number; slBufferPips: number } {
  const slBufferPips = slBufferPipsForTimeframeMinutes(timeframe);
  const buffer = calculatePipDistance(symbol, slBufferPips, pipSize) + extraBufferPrice;
  return { stopLoss: formatPrice(symbol, patternLow - buffer), slBufferPips };
}

export function sellStopLossPrice(
  symbol: string,
  patternHigh: number,
  timeframe: string,
  pipSize: number,
  extraBufferPrice = 0,
): { stopLoss: number; slBufferPips: number } {
  const slBufferPips = slBufferPipsForTimeframeMinutes(timeframe);
  const buffer = calculatePipDistance(symbol, slBufferPips, pipSize) + extraBufferPrice;
  return { stopLoss: formatPrice(symbol, patternHigh + buffer), slBufferPips };
}