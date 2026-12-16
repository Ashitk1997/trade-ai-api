import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import type { PriceBar } from './strategy.types';
import { aggregateBars, PUBLIC_HOURLY_AGGREGATION, yahooIntervalAndRange, yahooSymbolForMt5 } from './public-market-bars.util';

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
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${interval}&range=${range}`;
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
    if (!quote || !timestamps.length) {
      throw new BadGatewayException(`No public candles found for ${symbol.trim()}.`);
    }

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

    if (!bars.length) {
      throw new BadGatewayException(`No public candles found for ${symbol.trim()}.`);
    }

    const series = aggregateBars(bars, PUBLIC_HOURLY_AGGREGATION[timeframe] ?? 1);

    const cap = Math.max(20, Math.min(maxBars, 2000));
    return series.slice(-cap);
  }
}