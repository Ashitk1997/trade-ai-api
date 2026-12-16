import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Underlying } from '../broker/broker.types';
import { Bar } from '../strategy/strategy.types';

const KEY: Record<Underlying, string> = {
  NIFTY: 'NSE_INDEX|Nifty 50', BANKNIFTY: 'NSE_INDEX|Nifty Bank', SENSEX: 'BSE_INDEX|SENSEX',
};

/** Upstox has one-minute candles from January 2022. */
export const UPSTOX_FIRST_DAY = '2022-01-01';

/**
 * Past index candles from Upstox with the server's own read-only token (UPSTOX_ANALYTICS_TOKEN, also used by the
 * India candlestick page). Only for backtests: live trading uses the customer's broker. Old option prices
 * need the paid Upstox Plus plan and are not read here; premium.ts calculates them from India VIX.
 */
@Injectable()
export class UpstoxIndex {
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

  private async candles(key: string, from: string, to: string): Promise<Bar[]> {
    const response = await fetch(
      `https://api.upstox.com/v3/historical-candle/${encodeURIComponent(key)}/minutes/1/${to}/${from}`,
      {
        headers: { Authorization: `Bearer ${this.token()}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      },
    );
    const body = (await response.json().catch(() => null)) as {
      status?: string;
      data?: { candles?: Array<[string, number, number, number, number]> };
      errors?: Array<{ message?: string }>;
    } | null;
    if (!response.ok || body?.status !== 'success') {
      const detail = body?.errors?.[0]?.message?.slice(0, 200) ?? '';
      throw new Error(`Upstox sent no index candles (HTTP ${response.status}) ${detail}`.trim());
    }
    return (body.data?.candles ?? [])
      .map(([time, open, high, low, close]) => ({ time: Date.parse(time) / 1000, open, high, low, close }))
      .filter((bar) => Object.values(bar).every(Number.isFinite))
      .sort((a, b) => a.time - b.time);
  }
}
