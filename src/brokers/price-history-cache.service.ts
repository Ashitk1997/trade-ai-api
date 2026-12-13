import { Injectable } from '@nestjs/common';
import { MetaRpcPriceBar } from './metarpc.types';

const MAX_ENTRIES = 120;

function cacheTtlMs(timeframe: number): number {
  if (timeframe <= 1) return 12_000;
  if (timeframe <= 5) return 20_000;
  if (timeframe <= 15) return 30_000;
  return 45_000;
}

export type PriceHistoryKeyInput = {
  symbol: string;
  timeframe: number;
  maxBars: number;
  fromTime?: number;
  toTime?: number;
};

@Injectable()
export class PriceHistoryCacheService {
  private readonly entries = new Map<string, { expiresAt: number; bars: MetaRpcPriceBar[] }>();
  private readonly inflight = new Map<string, Promise<MetaRpcPriceBar[]>>();

  async getOrLoad(
    terminalId: string,
    input: PriceHistoryKeyInput,
    load: () => Promise<MetaRpcPriceBar[]>,
    ttlMs = cacheTtlMs(Number(input.timeframe) || 5),
  ): Promise<MetaRpcPriceBar[]> {
    const normalized: PriceHistoryKeyInput = {
      ...input,
      symbol: input.symbol.trim(),
      timeframe: Math.floor(Number(input.timeframe) || 5),
      maxBars: Math.floor(Number(input.maxBars) || 1),
    };
    const key = this.cacheKey(terminalId, normalized);
    const now = Date.now();
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.bars;
    }

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const promise = load()
      .then((bars) => {
        this.entries.set(key, { expiresAt: now + ttlMs, bars });
        this.inflight.delete(key);
        this.prune(now);
        return bars;
      })
      .catch((error) => {
        this.inflight.delete(key);
        throw error;
      });
    this.inflight.set(key, promise);
    return promise;
  }

  private cacheKey(terminalId: string, input: PriceHistoryKeyInput): string {
    return [
      terminalId.trim(),
      input.symbol.trim(),
      input.timeframe,
      input.maxBars,
      input.fromTime ?? 0,
      input.toTime ?? 0,
    ].join('\0');
  }

  private prune(now: number) {
    if (this.entries.size <= MAX_ENTRIES) return;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
      if (this.entries.size <= MAX_ENTRIES) return;
    }
    const overflow = this.entries.size - MAX_ENTRIES;
    if (overflow <= 0) return;
    const keys = [...this.entries.keys()].slice(0, overflow);
    for (const key of keys) this.entries.delete(key);
  }
}
