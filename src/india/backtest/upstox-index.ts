import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LOOKBACK_DAYS, Underlying } from '../broker/broker.types';
import { istClock } from '../market/session';
import { Bar, Timeframe } from '../strategy/strategy.types';
import { groupMinutes } from './simulate';

const KEY: Record<Underlying, string> = {
  NIFTY: 'NSE_INDEX|Nifty 50', BANKNIFTY: 'NSE_INDEX|Nifty Bank', SENSEX: 'BSE_INDEX|SENSEX',
};

/** Upstox has one-minute candles from January 2022. */
export const UPSTOX_FIRST_DAY = '2022-01-01';

const BASE = 'https://api.upstox.com/v3';
const BASE_V2 = 'https://api.upstox.com/v2';
/** Keys asked for in this time are fetched together, so all accounts share one request. */
const WANTED_MS = 10_000;
const PAUSE_MS = 5_000;
/** Days asked for in one request of one-minute candles. */
const MONTH_DAYS = 28;

/** One strike of the Upstox option chain: open interest now and at the last close, and the last price. */
export interface ChainSide {
  key: string;
  ltp: number;
  oi: number;
  prevOi: number;
}

export interface ChainRow {
  strike: number;
  call?: ChainSide;
  put?: ChainSide;
}

export interface OptionChain {
  expiry: string;
  spot: number;
  rows: ChainRow[];
}

interface Quote {
  /** Missing when Upstox sent no price for this key. */
  price?: number;
  at: number;
}

/**
 * Prices from Upstox with the server's own read-only token (UPSTOX_ANALYTICS_TOKEN, free, also used by the India
 * candlestick page): index candles for backtests, and live prices and candles for brokers that charge for them.
 * It cannot place orders. Old option prices need the paid Upstox Plus plan and are not read here; premium.ts
 * calculates them from India VIX.
 */
@Injectable()
export class UpstoxIndex {
  /** Upstox allows 2,000 quote requests in 30 minutes; one every 2 seconds is 900. */
  quoteAgeMs = 2_000;
  private readonly quotes = new Map<string, Quote>();
  private readonly wantedAt = new Map<string, number>();
  private quoting?: Promise<void>;
  private failure?: { error: unknown; until: number };
  private readonly past = new Map<string, Promise<Bar[]>>();
  private readonly current = new Map<string, { now: number; bars: Promise<Bar[]> }>();
  private readonly contracts = new Map<string, Promise<{ expiries: string[]; lotSize?: number }>>();

  constructor(private readonly config: ConfigService) {}

  private token(): string {
    return this.config.get<string>('UPSTOX_ANALYTICS_TOKEN')?.trim() ?? '';
  }

  configured(): boolean {
    return this.token().length > 0;
  }

  /** One-minute candles, both days included, at most one month. */
  minutes(underlying: Underlying, from: string, to: string): Promise<Bar[]> {
    return this.candles(KEY[underlying], from, to);
  }

  /** India VIX, the expected yearly movement of the NIFTY in percent. */
  vix(from: string, to: string): Promise<Bar[]> {
    return this.candles('NSE_INDEX|India VIX', from, to);
  }

  indexKey(underlying: Underlying): string {
    return KEY[underlying];
  }

  /** Last prices by Upstox instrument key, at most `quoteAgeMs` old; keys without a price are left out. */
  async prices(keys: string[]): Promise<Map<string, number>> {
    for (const key of keys) this.wantedAt.set(key, Date.now());
    const old = () => keys.some((key) => Date.now() - (this.quotes.get(key)?.at ?? 0) >= this.quoteAgeMs);
    if (this.quoting && old()) await this.quoting.catch(() => undefined);
    if (old()) {
      if (this.failure && Date.now() < this.failure.until) throw this.failure.error;
      this.quoting ??= this.fetchQuotes().finally(() => { this.quoting = undefined; });
      await this.quoting;
    }
    const out = new Map<string, number>();
    for (const key of keys) {
      const price = this.quotes.get(key)?.price;
      if (price !== undefined) out.set(key, price);
    }
    return out;
  }

  private async fetchQuotes(): Promise<void> {
    const now = Date.now();
    for (const [key, at] of this.wantedAt) {
      if (now - at <= WANTED_MS) continue;
      this.wantedAt.delete(key);
      this.quotes.delete(key);
    }
    const keys = [...this.wantedAt.keys()];
    try {
      // Upstox takes at most 500 keys at once.
      for (let i = 0; i < keys.length; i += 500) {
        const part = keys.slice(i, i + 500);
        const data = await this.get<Record<string, { instrument_token?: string; last_price?: number }>>(
          `${BASE}/market-quote/ltp?instrument_key=${encodeURIComponent(part.join(','))}`, 'prices', 10_000,
        );
        const found = new Map(Object.values(data ?? {}).map((row) => [row.instrument_token, Number(row.last_price)]));
        for (const key of part) {
          const price = found.get(key);
          this.quotes.set(key, { at: Date.now(), ...(price !== undefined && price > 0 ? { price } : {}) });
        }
      }
      this.failure = undefined;
    } catch (error) {
      this.failure = { error, until: Date.now() + PAUSE_MS };
      throw error;
    }
  }

  /**
   * Finished index candles of the last `days` days up to `now` (epoch seconds), built from one-minute candles
   * exactly like a backtest does. A candle is left out until its last minute has arrived.
   */
  async liveCandles(underlying: Underlying, timeframe: Timeframe, now: number, days = LOOKBACK_DAYS): Promise<Bar[]> {
    const minutes = [...await this.pastMinutes(underlying, now, days), ...await this.todayMinutes(underlying, now)]
      .filter((bar) => bar.time + 60 <= now);
    const newest = minutes[minutes.length - 1];
    return groupMinutes(minutes, timeframe).filter((bar) => bar.time + timeframe * 60 <= newest.time + 60);
  }

  /** The days before today do not change, so they are read once a day. */
  private pastMinutes(underlying: Underlying, now: number, days: number): Promise<Bar[]> {
    const key = `${underlying}:${days}:${istClock(now).day}`;
    let bars = this.past.get(key);
    if (!bars) {
      for (const old of this.past.keys()) if (old.startsWith(`${underlying}:${days}:`)) this.past.delete(old);
      bars = this.completePast(underlying, now, days);
      this.past.set(key, bars);
      bars.catch(() => this.past.delete(key));
    }
    return bars;
  }

  /**
   * Upstox publishes a day's candles some hours after it ended. Without the last trading day a strategy would take the
   * high and low of an older one, so this fails until they are there.
   */
  private async completePast(underlying: Underlying, now: number, days: number): Promise<Bar[]> {
    const bars: Bar[] = [];
    // One request holds at most a month.
    for (let back = days; back >= 1; back -= MONTH_DAYS) {
      const last = Math.max(1, back - MONTH_DAYS + 1);
      bars.push(...await this.minutes(underlying, istClock(now - back * 86_400).day, istClock(now - last * 86_400).day));
    }
    const newest = bars.length ? istClock(bars[bars.length - 1].time).day : '';
    for (let back = 1; back <= LOOKBACK_DAYS; back += 1) {
      const { day, weekday } = istClock(now - back * 86_400);
      if (newest >= day) return bars;
      if (weekday === 0 || weekday === 6 || await this.isHoliday(day)) continue;
      throw new Error(`Upstox has no ${underlying} candles of ${day} yet. No new trade is looked for until they arrive.`);
    }
    throw new Error(`Upstox has no ${underlying} candles of the last ${LOOKBACK_DAYS} days.`);
  }

  /** NSE and BSE close on the same days. */
  private async isHoliday(day: string): Promise<boolean> {
    const rows = await this.get<Array<{ closed_exchanges?: string[] }>>(`${BASE_V2}/market/holidays/${day}`, 'holidays', 10_000);
    return (rows ?? []).some((row) => row.closed_exchanges?.includes('NSE'));
  }

  /** Option expiries (YYYY-MM-DD, oldest first) of an index; read once a day. */
  async optionExpiries(underlying: Underlying, now: number): Promise<string[]> {
    return (await this.optionContracts(underlying, now)).expiries;
  }

  /** Lot size of the index's options today; undefined when Upstox did not say. */
  async optionLotSize(underlying: Underlying, now: number): Promise<number | undefined> {
    return (await this.optionContracts(underlying, now)).lotSize;
  }

  private optionContracts(underlying: Underlying, now: number): Promise<{ expiries: string[]; lotSize?: number }> {
    const key = `${underlying}:${istClock(now).day}`;
    let found = this.contracts.get(key);
    if (!found) {
      for (const old of this.contracts.keys()) if (old.startsWith(`${underlying}:`)) this.contracts.delete(old);
      found = this.get<Array<{ expiry?: string; lot_size?: number }>>(
        `${BASE_V2}/option/contract?instrument_key=${encodeURIComponent(KEY[underlying])}`, 'option contracts', 15_000,
      ).then((rows) => {
        const list = rows ?? [];
        const expiries = [...new Set(list.map((row) => row.expiry ?? '').filter(Boolean))].sort();
        const nearest = list.filter((row) => row.expiry === expiries.find((day) => day >= istClock(now).day));
        const lotSize = Number(nearest[0]?.lot_size ?? list[0]?.lot_size);
        return { expiries, ...(lotSize > 0 ? { lotSize } : {}) };
      });
      this.contracts.set(key, found);
      found.catch(() => this.contracts.delete(key));
    }
    return found;
  }

  /** The option chain of one expiry: every strike with its call and put open interest and price. */
  async optionChain(underlying: Underlying, expiry: string): Promise<OptionChain> {
    type Side = { instrument_key?: string; market_data?: { ltp?: number; oi?: number; prev_oi?: number } };
    const data = await this.get<Array<{ strike_price?: number; underlying_spot_price?: number; call_options?: Side; put_options?: Side }>>(
      `${BASE_V2}/option/chain?instrument_key=${encodeURIComponent(KEY[underlying])}&expiry_date=${expiry}`, 'option chain', 15_000,
    );
    const side = (row?: Side): ChainSide | undefined => row?.instrument_key ? {
      key: row.instrument_key,
      ltp: Number(row.market_data?.ltp ?? 0),
      oi: Number(row.market_data?.oi ?? 0),
      prevOi: Number(row.market_data?.prev_oi ?? 0),
    } : undefined;
    const rows = (data ?? [])
      .filter((row) => Number.isFinite(row.strike_price))
      .map((row) => ({ strike: Number(row.strike_price), call: side(row.call_options), put: side(row.put_options) }))
      .sort((a, b) => a.strike - b.strike);
    return { expiry, spot: Number(data?.[0]?.underlying_spot_price ?? 0), rows };
  }

  /**
   * Many NSE stocks (at most 500 keys) in one request: the last price, the one-minute candle before the current one and
   * the current one. Candle times are epoch seconds of the candle's start.
   */
  async stockMinutes(keys: string[]): Promise<Map<string, { price: number; candles: Bar[] }>> {
    return this.ohlc(keys, 'I1');
  }

  /** Today's day candle of many stocks (at most 500 keys), started at IST midnight. */
  async stockDays(keys: string[]): Promise<Map<string, { price: number; candles: Bar[] }>> {
    return this.ohlc(keys, '1d');
  }

  private async ohlc(keys: string[], interval: 'I1' | '1d') {
    type Candle = { open: number; high: number; low: number; close: number; ts: number } | null;
    const data = await this.get<Record<string, { last_price: number; instrument_token: string; prev_ohlc?: Candle; live_ohlc?: Candle }>>(
      `${BASE}/market-quote/ohlc?interval=${interval}&instrument_key=${encodeURIComponent(keys.join(','))}`, 'stock prices', 15_000,
    );
    return new Map(Object.values(data ?? {}).map((row) => [row.instrument_token, {
      price: row.last_price,
      candles: [row.prev_ohlc, row.live_ohlc].flatMap((one) => (one && one.close > 0
        ? [{ time: one.ts / 1000, open: one.open, high: one.high, low: one.low, close: one.close }] : [])),
    }] as const));
  }

  /** Candles of one stock, both days included: 15 and 30 minutes, days, weeks (from Monday) or months. */
  stockHistory(key: string, candle: 15 | 30 | 'day' | 'week' | 'month', from: string, to: string): Promise<Bar[]> {
    const unit = typeof candle === 'number' ? `minutes/${candle}` : `${candle}s/1`;
    return this.candleRows(`${BASE}/historical-candle/${encodeURIComponent(key)}/${unit}/${to}/${from}`, 20_000);
  }

  /** Today's 15-minute candles of one stock, the one still forming included. */
  stockToday(key: string): Promise<Bar[]> {
    return this.candleRows(`${BASE}/historical-candle/intraday/${encodeURIComponent(key)}/minutes/15`, 15_000);
  }

  /** Accounts that ask in the same moment share one request. */
  private todayMinutes(underlying: Underlying, now: number): Promise<Bar[]> {
    const last = this.current.get(underlying);
    if (last && now >= last.now && now - last.now < 3 && Math.floor(now / 60) === Math.floor(last.now / 60)) return last.bars;
    const bars = this.candleRows(`${BASE}/historical-candle/intraday/${encodeURIComponent(KEY[underlying])}/minutes/1`, 10_000);
    this.current.set(underlying, { now, bars });
    bars.catch(() => this.current.delete(underlying));
    return bars;
  }

  private candles(key: string, from: string, to: string): Promise<Bar[]> {
    return this.candleRows(`${BASE}/historical-candle/${encodeURIComponent(key)}/minutes/1/${to}/${from}`, 30_000);
  }

  private async get<T>(url: string, what: string, timeoutMs: number): Promise<T | undefined> {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${this.token()}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await response.json().catch(() => null)) as {
      status?: string; data?: T; errors?: Array<{ message?: string }>;
    } | null;
    if (!response.ok || body?.status !== 'success') {
      const detail = body?.errors?.[0]?.message?.slice(0, 200) ?? '';
      throw new Error(`Upstox sent no ${what} (HTTP ${response.status}) ${detail}`.trim());
    }
    return body.data;
  }

  private async candleRows(url: string, timeoutMs: number): Promise<Bar[]> {
    const data = await this.get<{ candles?: Array<[string, number, number, number, number]> }>(url, 'index candles', timeoutMs);
    return (data?.candles ?? [])
      .map(([time, open, high, low, close]) => ({ time: Date.parse(time) / 1000, open, high, low, close }))
      .filter((bar) => Object.values(bar).every(Number.isFinite))
      .sort((a, b) => a.time - b.time);
  }
}
