import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PriceBar } from '../../strategies/strategy.types';
import type { CandlestickTimeframe } from '../../candlestick-strategies/candlestick-strategy.types';
import { upstoxIntervalForTimeframe } from './upstox-interval.util';
import { UpstoxConnectionService } from './upstox-connection.service';
import { upstoxFetch } from './upstox-http.util';

type CandleRow = [string, number, number, number, number, number, number];

@Injectable()
export class UpstoxMarketDataService {
  private readonly logger = new Logger(UpstoxMarketDataService.name);

  constructor(private readonly upstox: UpstoxConnectionService) {}

  async getBars(
    ownerId: string,
    instrumentKey: string,
    timeframe: CandlestickTimeframe,
    maxBars = 400,
  ): Promise<PriceBar[]> {
    const token = await this.upstox.requireAccessToken(ownerId);
    const key = instrumentKey.trim();
    const { unit, interval } = upstoxIntervalForTimeframe(timeframe);
    const to = this.istDateString(0);
    const from = this.istDateString(this.lookbackDays(timeframe, maxBars));
    const encoded = encodeURIComponent(key);
    const url =
      `https://api.upstox.com/v3/historical-candle/${encoded}/${unit}/${interval}/${to}/${from}`;

    const res = await upstoxFetch(
      url,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      },
      `historical ${key} ${timeframe}`,
    );
    if (!res) return [];

    let body: {
      status?: string;
      data?: { candles?: CandleRow[] };
      errors?: Array<{ message?: string }>;
    };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      this.logger.warn(`Upstox historical invalid JSON for ${key}`);
      return [];
    }
    if (!res.ok || body.status !== 'success') {
      const msg = body.errors?.[0]?.message ?? `Upstox historical HTTP ${res.status}`;
      this.logger.warn(`Upstox candles failed for ${key}: ${msg}`);
      return [];
    }
    const candles = body.data?.candles ?? [];
    const bars = candles
      .map((row) => this.rowToBar(row))
      .filter((b): b is PriceBar => b !== null)
      .sort((a, b) => a.time - b.time);
    if (bars.length < maxBars) return bars;
    return bars.slice(-maxBars);
  }

  /** IST calendar dates (YYYY-MM-DD) for backtest windows; chunks requests per Upstox limits. */
  async getBarsInDateRange(
    ownerId: string,
    instrumentKey: string,
    timeframe: CandlestickTimeframe,
    fromDate: string,
    toDate: string,
    maxBars = 12_000,
  ): Promise<PriceBar[]> {
    const from = fromDate.trim();
    const to = toDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      throw new BadRequestException('fromDate and toDate must be YYYY-MM-DD (IST).');
    }
    if (from > to) throw new BadRequestException('fromDate must be on or before toDate.');
    const { start, end } = this.istUnixBounds(from, to);
    const chunkDays = this.maxChunkDays(timeframe);
    const merged = new Map<number, PriceBar>();
    let cursorTo = to;
    let guard = 0;
    while (cursorTo >= from && guard < 64) {
      guard += 1;
      const cursorFrom = this.istDateAddDays(cursorTo, -(chunkDays - 1));
      const chunkFrom = cursorFrom < from ? from : cursorFrom;
      const chunk = await this.fetchHistoricalChunk(ownerId, instrumentKey, timeframe, cursorTo, chunkFrom);
      for (const bar of chunk) {
        if (bar.time < start || bar.time > end) continue;
        merged.set(bar.time, bar);
      }
      if (chunkFrom <= from) break;
      cursorTo = this.istDateAddDays(chunkFrom, -1);
      if (merged.size >= maxBars) break;
    }
    const bars = [...merged.values()].sort((a, b) => a.time - b.time);
    if (bars.length > maxBars) return bars.slice(-maxBars);
    return bars;
  }

  async getLastPrice(ownerId: string, instrumentKey: string): Promise<{ bid: number; ask: number } | null> {
    const token = await this.upstox.requireAccessToken(ownerId);
    const encoded = encodeURIComponent(instrumentKey.trim());
    const url = `https://api.upstox.com/v2/market-quote/ltp?instrument_key=${encoded}`;
    const res = await upstoxFetch(
      url,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      `ltp ${instrumentKey}`,
    );
    if (!res) return null;
    let body: {
      status?: string;
      data?: Record<string, { last_price?: number }>;
    };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      return null;
    }
    if (!res.ok || body.status !== 'success' || !body.data) return null;
    const first = Object.values(body.data)[0];
    const px = first?.last_price;
    if (px === undefined || !Number.isFinite(px)) return null;
    return { bid: px, ask: px };
  }

  private rowToBar(row: CandleRow): PriceBar | null {
    if (!row || row.length < 5) return null;
    const ts = Date.parse(row[0]);
    if (!Number.isFinite(ts)) return null;
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    if (![open, high, low, close].every(Number.isFinite)) return null;
    return {
      time: Math.floor(ts / 1000),
      open,
      high,
      low,
      close,
    };
  }

  private async fetchHistoricalChunk(
    ownerId: string,
    instrumentKey: string,
    timeframe: CandlestickTimeframe,
    toDate: string,
    fromDate: string,
  ): Promise<PriceBar[]> {
    const token = await this.upstox.requireAccessToken(ownerId);
    const key = instrumentKey.trim();
    const { unit, interval } = upstoxIntervalForTimeframe(timeframe);
    const encoded = encodeURIComponent(key);
    const url =
      `https://api.upstox.com/v3/historical-candle/${encoded}/${unit}/${interval}/${toDate}/${fromDate}`;
    const res = await upstoxFetch(
      url,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      },
      `historical ${key} ${timeframe} ${fromDate}..${toDate}`,
    );
    if (!res) return [];
    let body: {
      status?: string;
      data?: { candles?: CandleRow[] };
      errors?: Array<{ message?: string }>;
    };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      return [];
    }
    if (!res.ok || body.status !== 'success') {
      const msg = body.errors?.[0]?.message ?? `Upstox historical HTTP ${res.status}`;
      this.logger.warn(`Upstox candles failed for ${key}: ${msg}`);
      return [];
    }
    return (body.data?.candles ?? [])
      .map((row) => this.rowToBar(row))
      .filter((b): b is PriceBar => b !== null)
      .sort((a, b) => a.time - b.time);
  }

  private maxChunkDays(tf: CandlestickTimeframe): number {
    if (tf === '1M' || tf === '5M' || tf === '15M') return 25;
    if (tf === '30M' || tf === '1H') return 90;
    return 365;
  }

  private istUnixBounds(fromDate: string, toDate: string): { start: number; end: number } {
    const start = this.istDateToUnix(fromDate, 0, 0, 0);
    const end = this.istDateToUnix(toDate, 23, 59, 59);
    return { start, end };
  }

  private istDateToUnix(ymd: string, hour: number, minute: number, second: number): number {
    const iso = `${ymd}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}+05:30`;
    return Math.floor(Date.parse(iso) / 1000);
  }

  private istDateAddDays(ymd: string, deltaDays: number): string {
    const [y, m, d] = ymd.split('-').map(Number);
    const noon = new Date(Date.UTC(y, m - 1, d, 6, 30, 0));
    noon.setUTCDate(noon.getUTCDate() + deltaDays);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(noon);
  }

  private lookbackDays(tf: CandlestickTimeframe, maxBars: number): number {
    const minutesPerBar: Record<CandlestickTimeframe, number> = {
      '1M': 1,
      '5M': 5,
      '15M': 15,
      '30M': 30,
      '1H': 60,
      '4H': 240,
      '1D': 1440,
    };
    const mins = minutesPerBar[tf] * maxBars;
    // Upstox: ≤15m bars → max ~1 month window; cap lookback to avoid huge ranges.
    const tradingDays = Math.ceil(mins / (60 * 5.5)) + 3;
    if (tf === '1M' || tf === '5M' || tf === '15M') {
      return Math.min(Math.max(tradingDays, 5), 28);
    }
    return Math.min(Math.max(tradingDays, 7), 120);
  }

  private istDateString(daysAgo: number): string {
    const d = new Date(Date.now() - daysAgo * 86_400_000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
  }
}