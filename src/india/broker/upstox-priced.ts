import { UpstoxIndex } from '../backtest/upstox-index';
import { Bar, Timeframe } from '../strategy/strategy.types';
import { BrokerAuthError, BrokerCredentials, InstrumentRef, priceKey, Underlying, UNDERLYINGS } from './broker.types';

/** The exchange's option ids are the same at Dhan, Zerodha, Angel One and Upstox; only the segment names differ. */
const UPSTOX_SEGMENT: Record<string, string> = { NSE_FNO: 'NSE_FO', BSE_FNO: 'BSE_FO' };
const INDEX_SEGMENT = 'IDX';

/** Upstox's key of an option, e.g. NSE_FO|58626. */
export const upstoxOptionKey = ({ segment, id }: InstrumentRef) => `${UPSTOX_SEGMENT[segment] ?? segment}|${id}`;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** "NIFTY 22 DEC 25650 CALL", the way Dhan names a contract, so every broker's trades read the same. */
export function optionDisplayName(underlying: Underlying, expiry: string, strike: number, optionType: 'CE' | 'PE'): string {
  const [, month, day] = expiry.split('-');
  return `${underlying} ${day} ${MONTHS[Number(month) - 1]} ${strike} ${optionType === 'CE' ? 'CALL' : 'PUT'}`;
}

/** Segment of our option refs for an exchange name (NFO/BFO at Zerodha and Angel One). */
export const optionSegment = (exchange: string) => (exchange === 'BFO' ? 'BSE_FNO' : 'NSE_FNO');
export const exchangeOf = (segment: string) => (segment === 'BSE_FNO' ? 'BFO' : 'NFO');

/**
 * Live index candles and prices from the server's Upstox token (UPSTOX_ANALYTICS_TOKEN), for brokers whose own market
 * data is paid or not used. Such a broker is needed only for logging in and orders.
 */
export abstract class UpstoxPriced {
  constructor(protected readonly upstox: UpstoxIndex) {}

  abstract readonly name: string;

  /** The login gives no prices, so paper trading goes on after it has ended. */
  needsLogin(): boolean {
    return false;
  }

  protected assertPrices(): void {
    if (!this.upstox.configured()) {
      throw new BrokerAuthError(`${this.name} needs live prices from the server (UPSTOX_ANALYTICS_TOKEN), which is not set up.`);
    }
  }

  indexRef(underlying: Underlying): InstrumentRef {
    return { segment: INDEX_SEGMENT, id: underlying };
  }

  candles(_credentials: BrokerCredentials, underlying: Underlying, timeframe: Timeframe, now: number, days?: number): Promise<Bar[]> {
    return this.upstox.liveCandles(underlying, timeframe, now, days);
  }

  async prices(_credentials: BrokerCredentials, refs: InstrumentRef[]): Promise<Map<string, number>> {
    if (!refs.length) return new Map();
    const keys = new Map(refs.map((ref) => [priceKey(ref), this.upstoxKey(ref)]));
    const prices = await this.upstox.prices([...new Set(keys.values())]);
    return new Map([...keys].flatMap(([key, upstoxKey]) => {
      const price = prices.get(upstoxKey);
      return price === undefined ? [] : [[key, price] as const];
    }));
  }

  private upstoxKey({ segment, id }: InstrumentRef): string {
    if (segment === INDEX_SEGMENT && (UNDERLYINGS as readonly string[]).includes(id)) return this.upstox.indexKey(id as Underlying);
    return `${UPSTOX_SEGMENT[segment] ?? segment}|${id}`;
  }
}

/** Waits so that calls of one kind stay this far apart, per login. */
export class Pacer {
  private readonly nextSlot = new Map<string, number>();

  async wait(key: string, gapMs: number): Promise<void> {
    const slot = Math.max(Date.now(), this.nextSlot.get(key) ?? 0);
    this.nextSlot.set(key, slot + gapMs);
    const wait = slot - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** Reads a number from the first of these fields that has one. Brokers send numbers as text too. */
export function numberField(row: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))) return Number(value);
  }
  return undefined;
}

/** Price as the brokers want it: two decimals. */
export const money = (value: number) => (Math.round(value * 100) / 100).toFixed(2);
