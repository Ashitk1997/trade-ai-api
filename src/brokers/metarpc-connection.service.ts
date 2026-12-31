import { Injectable } from '@nestjs/common';
import { BrokerPlatform } from './broker-account.schema';
import { MetaRpcAdapter } from './metarpc-adapter';
import { PriceHistoryCacheService } from './price-history-cache.service';
import { MetaRpcLiveTicksService } from './metarpc-live-ticks.service';
import { TerminalReadCacheService } from './terminal-read-cache.service';

const POSITIONS_CACHE_MS = 4_000;
const SUMMARY_CACHE_MS = 4_000;
const PENDING_CACHE_MS = 4_000;
const TICK_FALLBACK_CACHE_MS = 2_000;
const STALE_READ_MS = 60_000;
import {
  MetaRpcConnectionResult,
  MetaRpcConnectInput,
  MetaRpcHealth,
  MetaRpcOrderSendInput,
  MetaRpcOrderSendResult,
  MetaRpcOpenedOrder,
  MetaRpcSymbolTick,
  MetaRpcAccountSummary,
  MetaRpcSymbolSpec,
  MetaRpcPositionInfo,
  MetaRpcOrderCloseResult,
  MetaRpcOrderModifyResult,
} from './metarpc.types';

@Injectable()
export class MetaRpcConnectionService {
  constructor(
    private readonly mt4: MetaRpcAdapter,
    private readonly mt5: MetaRpcAdapter,
    private readonly priceHistoryCache: PriceHistoryCacheService,
    private readonly liveTicks: MetaRpcLiveTicksService,
    private readonly readCache: TerminalReadCacheService,
  ) {}

  connect(input: MetaRpcConnectInput): Promise<MetaRpcConnectionResult> {
    return this.adapter(input.platform).connect(input);
  }

  checkConnect(platform: BrokerPlatform, terminalId: string): Promise<MetaRpcHealth> {
    return this.adapter(platform).checkConnect(terminalId);
  }

  disconnect(platform: BrokerPlatform, terminalId: string): Promise<void> {
    return this.adapter(platform).disconnect(terminalId);
  }

  orderSend(
    platform: BrokerPlatform,
    terminalId: string,
    input: MetaRpcOrderSendInput,
  ): Promise<MetaRpcOrderSendResult> {
    return this.adapter(platform).orderSend(terminalId, input);
  }

  symbolInfoTick(platform: BrokerPlatform, terminalId: string, symbol: string): Promise<MetaRpcSymbolTick> {
    if (platform === 'MT5') {
      const tick = this.liveTicks.latest(terminalId, symbol);
      if (tick) return Promise.resolve(tick);
    }
    return this.symbolInfoTickFallback(platform, terminalId, symbol);
  }

  symbolInfoTickFallback(platform: BrokerPlatform, terminalId: string, symbol: string): Promise<MetaRpcSymbolTick> {
    const key = `tick:${platform}:${terminalId}:${symbol.trim().toUpperCase()}`;
    return this.cached(key, TICK_FALLBACK_CACHE_MS, () =>
      this.adapter(platform).symbolInfoTick(terminalId, symbol),
    );
  }

  openedOrders(platform: BrokerPlatform, terminalId: string): Promise<MetaRpcOpenedOrder[]> {
    return this.adapter(platform).openedOrders(terminalId);
  }

  listPositions(platform: BrokerPlatform, terminalId: string): Promise<MetaRpcPositionInfo[]> {
    const key = `pos:${platform}:${terminalId}`;
    return this.cached(key, POSITIONS_CACHE_MS, () => this.adapter(platform).listPositions(terminalId));
  }

  listPendingOrders(platform: BrokerPlatform, terminalId: string): Promise<MetaRpcPositionInfo[]> {
    const key = `pending:${platform}:${terminalId}`;
    return this.cached(key, PENDING_CACHE_MS, () => this.adapter(platform).listPendingOrders(terminalId));
  }

  /** Positions / pending only — keeps account summary on the normal TTL. */
  invalidateTerminalPositionReads(platform: BrokerPlatform, terminalId: string) {
    const prefix = `${platform}:${terminalId}`;
    this.readCache.invalidate(`pos:${prefix}`);
    this.readCache.invalidate(`pending:${prefix}`);
  }

  invalidateTerminalReads(platform: BrokerPlatform, terminalId: string) {
    this.invalidateTerminalPositionReads(platform, terminalId);
    this.readCache.invalidate(`summary:${platform}:${terminalId}`);
  }

  orderClose(
    platform: BrokerPlatform,
    terminalId: string,
    input: { ticket: number; volume?: number; slippage?: number },
  ): Promise<MetaRpcOrderCloseResult> {
    return this.adapter(platform).orderClose(terminalId, input);
  }

  orderModify(
    platform: BrokerPlatform,
    terminalId: string,
    input: { ticket: number; price?: number; stopLoss?: number; takeProfit?: number },
  ): Promise<MetaRpcOrderModifyResult> {
    return this.adapter(platform).orderModify(terminalId, input);
  }

  priceHistory(
    platform: BrokerPlatform,
    terminalId: string,
    input: { symbol: string; timeframe: number; maxBars: number; fromTime?: number; toTime?: number; pageSize?: number },
  ) {
    return this.priceHistoryCache.getOrLoad(terminalId, input, () =>
      this.adapter(platform).priceHistory(terminalId, input),
    );
  }

  accountSummary(platform: BrokerPlatform, terminalId: string): Promise<MetaRpcAccountSummary> {
    const key = `summary:${platform}:${terminalId}`;
    return this.cached(key, SUMMARY_CACHE_MS, () => this.adapter(platform).accountSummary(terminalId));
  }

  tradeHistory(
    platform: BrokerPlatform,
    terminalId: string,
    input?: { pageSize?: number },
  ): Promise<MetaRpcPositionInfo[]> {
    return this.adapter(platform).tradeHistory(terminalId, input);
  }

  tradeHistoryPages(
    platform: BrokerPlatform,
    terminalId: string,
    input?: { since?: number },
  ): Promise<{ rows: MetaRpcPositionInfo[]; complete: boolean }> {
    return this.adapter(platform).tradeHistoryPages(terminalId, input);
  }

  symbolSpecification(platform: BrokerPlatform, terminalId: string, symbol: string): Promise<MetaRpcSymbolSpec> {
    return this.adapter(platform).symbolSpecification(terminalId, symbol);
  }

  private adapter(platform: BrokerPlatform): MetaRpcAdapter {
    return platform === 'MT4' ? this.mt4 : this.mt5;
  }

  private async cached<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    try {
      return await this.readCache.getOrLoad(key, ttlMs, loader);
    } catch (error) {
      const stale = this.readCache.peek<T>(key, STALE_READ_MS);
      if (stale !== undefined) return stale;
      throw error;
    }
  }
}