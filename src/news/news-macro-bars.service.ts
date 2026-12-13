import { Injectable, Logger } from '@nestjs/common';

type YahooChartResponse = {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          close?: (number | null)[];
        }>;
      };
    }>;
  };
};

export type MacroBar = { time: number; close: number };

@Injectable()
export class NewsMacroBarsService {
  private readonly logger = new Logger(NewsMacroBarsService.name);

  async loadBars(yahooSymbol: string, interval: '5m' | '15m', period1Sec: number, period2Sec: number): Promise<MacroBar[]> {
    const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}`);
    url.searchParams.set('interval', interval);
    url.searchParams.set('period1', String(period1Sec));
    url.searchParams.set('period2', String(period2Sec));
    try {
      const response = await fetch(url.toString(), {
        headers: { 'User-Agent': 'TradeNexusAI/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) return [];
      const payload = (await response.json()) as YahooChartResponse;
      const result = payload.chart?.result?.[0];
      const timestamps = result?.timestamp ?? [];
      const closes = result?.indicators?.quote?.[0]?.close ?? [];
      const bars: MacroBar[] = [];
      for (let i = 0; i < timestamps.length; i += 1) {
        const close = closes[i];
        const time = timestamps[i];
        if (time === undefined || close == null || !Number.isFinite(close)) continue;
        bars.push({ time, close });
      }
      return bars;
    } catch (error) {
      this.logger.warn(`Macro bars failed for ${yahooSymbol}: ${error instanceof Error ? error.message : error}`);
      return [];
    }
  }
}