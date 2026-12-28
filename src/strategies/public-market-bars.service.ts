import { BadGatewayException, BadRequestException, Injectable, Logger } from '@nestjs/common';
import { defaultServerOffset, isForexWeekend, ServerOffset, toServerBars } from './free-bars.util';
import type { PriceBar } from './strategy.types';
import { aggregateBars, PUBLIC_HOURLY_AGGREGATION, yahooBaseInterval, yahooIntervalAndRange, yahooSymbolForMt5 } from './public-market-bars.util';

type YahooChartResponse = {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: (number | null)[];
          high?: (number | null)[];
          low?: (number | null)[];
          close?: (number | null)[];
        }>;
      };
    }>;
    error?: { description?: string };
  };
};

@Injectable()
export class PublicMarketBarsService {
  private readonly logger = new Logger(PublicMarketBarsService.name);

  async load(symbol: string, timeframe: number, maxBars: number): Promise<PriceBar[]> {
    const yahooSymbol = yahooSymbolForMt5(symbol);
    const { interval, range } = yahooIntervalAndRange(timeframe, maxBars);
    const bars = await this.fetchBars(yahooSymbol, `interval=${interval}&range=${range}`);
    if (!bars.length) {
      throw new BadGatewayException(`No public candles found for ${symbol.trim()}.`);
    }

    const series = aggregateBars(bars, PUBLIC_HOURLY_AGGREGATION[timeframe] ?? 1);

    const cap = Math.max(20, Math.min(maxBars, 2000));
    return series.slice(-cap);
  }

  /**
   * Every candle Yahoo has in a period, newest `maxBars`, in the shape of MT5 candles (server time and `timeUtc`).
   * Yahoo keeps 1m candles for 29 days, 5m to 30m for 59 days and 60m for 2 years: an earlier start is moved up.
   */
  async history(
    symbol: string, periodSec: number, query: { fromTime: number; toTime: number; maxBars: number }, offsetAt: ServerOffset = defaultServerOffset,
  ): Promise<PriceBar[]> {
    const now = Math.floor(Date.now() / 1000);
    // The candle that is open at `toTime` is read to its end.
    const to = Math.min(query.toTime + periodSec, now);
    const base = yahooBaseInterval(periodSec, now - query.fromTime);
    const from = Math.max(query.fromTime, now - base.maxDays * 86_400);
    if (from >= to) {
      throw new BadRequestException(
        `Free data for this timeframe goes back ${base.maxDays} days only. Choose later dates or a higher timeframe, or connect MT5.`,
      );
    }
    const yahooSymbol = yahooSymbolForMt5(symbol);
    const raw: PriceBar[] = [];
    const step = base.daysPerCall * 86_400;
    for (let start = from; start < to; start += step) {
      const end = Math.min(start + step, to);
      raw.push(...await this.fetchBars(yahooSymbol, `interval=${base.interval}&period1=${start}&period2=${end}`));
    }
    const crypto = yahooSymbol.includes('-');
    const rows = crypto || base.interval === '1d' ? raw : raw.filter((bar) => !isForexWeekend(bar.time));
    if (!rows.length) throw new BadGatewayException(`No free candles found for ${symbol.trim()} on these dates.`);
    const bars = toServerBars(rows, periodSec, offsetAt).filter((bar) => bar.timeUtc! <= query.toTime);
    // The first candle may have begun before the data does.
    if (bars.length > 1 && rows[0].time > bars[0].timeUtc!) bars.shift();
    return bars.slice(-Math.max(1, query.maxBars));
  }

  /** The last traded price and its time (UTC seconds). */
  async latestPrice(symbol: string): Promise<{ price: number; at: number }> {
    const bars = await this.fetchBars(yahooSymbolForMt5(symbol), 'interval=1m&range=1d');
    const last = bars[bars.length - 1];
    if (!last) throw new BadGatewayException(`No free price found for ${symbol.trim()}.`);
    return { price: last.close, at: last.time };
  }

  private async fetchBars(yahooSymbol: string, query: string): Promise<PriceBar[]> {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?${query}`;
    let payload: YahooChartResponse;
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'TradeNexusAI/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) {
        throw new BadGatewayException('Public chart data is temporarily unavailable.');
      }
      payload = (await response.json()) as YahooChartResponse;
    } catch (error) {
      this.logger.warn(`Yahoo chart fetch failed for ${yahooSymbol}: ${error instanceof Error ? error.message : error}`);
      throw new BadGatewayException('Could not load public chart candles. Try again or connect MT5 for live prices.');
    }

    const result = payload.chart?.result?.[0];
    const timestamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    if (!quote || !timestamps.length) return [];

    const bars: PriceBar[] = [];
    for (let i = 0; i < timestamps.length; i += 1) {
      const open = quote.open?.[i];
      const high = quote.high?.[i];
      const low = quote.low?.[i];
      const close = quote.close?.[i];
      if (
        open == null || high == null || low == null || close == null
        || !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)
      ) {
        continue;
      }
      bars.push({ time: timestamps[i], open, high, low, close });
    }

    return bars;
  }
}
