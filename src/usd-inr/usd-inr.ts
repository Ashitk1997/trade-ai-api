import { Logger } from '@nestjs/common';

/** Live rupees for one US dollar, for the INR columns of backtests and reports. Nothing trades on it. */
const KEEP_MS = 60 * 60_000;
const RETRY_MS = 5 * 60_000;
const TIMEOUT_MS = 2_500;

const SOURCES: Array<{ name: string; url: string; read: (body: any) => unknown }> = [
  { name: 'Yahoo', url: 'https://query1.finance.yahoo.com/v8/finance/chart/INR=X?interval=1d&range=1d', read: (body) => body?.chart?.result?.[0]?.meta?.regularMarketPrice },
  { name: 'Frankfurter', url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR', read: (body) => body?.rates?.INR },
  { name: 'ExchangeRate-API', url: 'https://open.er-api.com/v6/latest/USD', read: (body) => body?.rates?.INR },
];

const logger = new Logger('UsdInr');
let last: number | undefined;
let nextLoadAt = 0;
let loading: Promise<number | undefined> | undefined;

async function load(): Promise<number | undefined> {
  for (const { name, url, read } of SOURCES) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'TradeNexusAI/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const rate = Number(read(await response.json()));
      // Anything else is not a dollar in rupees.
      if (!(rate > 50 && rate < 250)) throw new Error('no usable rate');
      last = Math.round(rate * 100) / 100;
      nextLoadAt = Date.now() + KEEP_MS;
      return last;
    } catch (error) {
      logger.warn(`${name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  nextLoadAt = Date.now() + RETRY_MS;
  return last;
}

/** The rate, at most an hour old; the last known one when no source answers; undefined when there never was one. */
export function usdInrRate(): Promise<number | undefined> {
  if (Date.now() < nextLoadAt) return Promise.resolve(last);
  loading ??= load().finally(() => { loading = undefined; });
  return loading;
}
