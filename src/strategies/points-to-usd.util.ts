/** Units in one standard lot. Brokers can differ, above all for crypto. */
const METAL_LOTS: Readonly<Record<string, number>> = { XAUUSD: 100, XAGUSD: 5_000 };
const CRYPTO = /^(BTC|ETH)USD/;
const FX_LOT = 100_000;
const CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF']);

/**
 * Profit in USD of a price move, or undefined when the symbol alone does not tell (crosses such as EURGBP, indices,
 * stocks). `price` converts pairs quoted in another currency (USDJPY).
 */
export function pointsToUsd(symbol: string, points: number, lots: number, price: number): number | undefined {
  const compact = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^GOLD/, 'XAUUSD').replace(/^SILVER/, 'XAGUSD');
  const pair = compact.slice(0, 6);
  if (METAL_LOTS[pair]) return points * lots * METAL_LOTS[pair];
  if (CRYPTO.test(compact)) return points * lots;
  const base = pair.slice(0, 3);
  const quote = pair.slice(3);
  if (!CURRENCIES.has(base) || !CURRENCIES.has(quote)) return undefined;
  if (quote === 'USD') return points * lots * FX_LOT;
  return base === 'USD' && price > 0 ? (points * lots * FX_LOT) / price : undefined;
}
