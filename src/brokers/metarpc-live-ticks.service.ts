import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type WebSocket from 'ws';
import { MetaRpcSymbolTick } from './metarpc.types';
import { normalizeUnixSeconds } from './metarpc-adapter';
import { symbolNamesForMrpcTick, tickSymbolMatches } from './metarpc-tick.util';
import { TerminalStreamRegistry } from './terminal-stream-registry';

const Ws = require('ws') as typeof import('ws');
const STALE_MS = 5_000;
const IDLE_MS = 60_000;
const RETRY_MS = 2_000;
const MAX_FEEDS_PER_TERMINAL = 16;

type TickListener = (tick: MetaRpcSymbolTick) => void;
type Feed = {
  terminalId: string;
  symbol: string;
  socket?: WebSocket;
  tick?: MetaRpcSymbolTick;
  receivedAt?: number;
  listeners: Set<TickListener>;
  idleTimer?: NodeJS.Timeout;
  retryTimer?: NodeJS.Timeout;
  release: () => void;
  closed: boolean;
};

@Injectable()
export class MetaRpcLiveTicksService implements OnModuleDestroy {
  private readonly logger = new Logger(MetaRpcLiveTicksService.name);
  private readonly feeds = new Map<string, Feed>();

  constructor(
    private readonly config: ConfigService,
    private readonly registry: TerminalStreamRegistry,
  ) {}

  /** Start MetaRPC OnSymbolTick WebSocket for this symbol (no-op if already running). */
  warmTickStream(terminalId: string, symbol: string) {
    this.ensureFeed(terminalId, symbol);
  }

  latest(terminalId: string, symbol: string): MetaRpcSymbolTick | undefined {
    const feed = this.ensureFeed(terminalId, symbol);
    if (!feed) return undefined;
    this.scheduleIdle(feed);
    if (!feed.socket || feed.socket.readyState !== Ws.OPEN || !feed.receivedAt
      || Date.now() - feed.receivedAt >= STALE_MS) return undefined;
    return feed.tick;
  }

  subscribe(terminalId: string, symbol: string, listener: TickListener): () => void {
    let feed: Feed | undefined;
    let retryTimer: NodeJS.Timeout | undefined;
    let closed = false;
    const attach = () => {
      if (closed) return;
      feed = this.ensureFeed(terminalId, symbol);
      if (!feed) {
        retryTimer = setTimeout(attach, RETRY_MS);
        retryTimer.unref();
        return;
      }
      if (feed.idleTimer) clearTimeout(feed.idleTimer);
      feed.idleTimer = undefined;
      feed.listeners.add(listener);
      const tick = this.latest(terminalId, symbol);
      if (tick) listener(tick);
    };
    attach();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (feed) {
        feed.listeners.delete(listener);
        this.scheduleIdle(feed);
      }
    };
  }

  onModuleDestroy() {
    for (const feed of [...this.feeds.values()]) this.dispose(feed);
  }

  private ensureFeed(terminalId: string, symbol: string): Feed | undefined {
    const normalized = symbol.trim();
    if (!terminalId.trim() || !normalized) return undefined;
    const key = this.key(terminalId, normalized);
    const existing = this.feeds.get(key);
    if (existing) return existing;
    const count = [...this.feeds.values()].filter((feed) => feed.terminalId.trim() === terminalId.trim()).length;
    if (count >= MAX_FEEDS_PER_TERMINAL) {
      this.logger.warn(`Live tick stream capacity reached for ${normalized}; polling remains available.`);
      return undefined;
    }
    if (!this.config.get<string>('META_RPC_API_KEY')) {
      this.logger.warn('MetaRPC API key is not configured; live tick stream unavailable.');
      return undefined;
    }
    const feed: Feed = {
      terminalId,
      symbol: normalized,
      listeners: new Set(),
      release: () => undefined,
      closed: false,
    };
    feed.release = this.registry.track(terminalId, () => this.dispose(feed));
    this.feeds.set(key, feed);
    this.connect(feed);
    return feed;
  }

  private connect(feed: Feed) {
    if (feed.closed) return;
    const apiKey = this.config.get<string>('META_RPC_API_KEY');
    if (!apiKey) {
      this.logger.warn('MetaRPC API key is not configured; live tick stream unavailable.');
      return;
    }
    const url = new URL('wss://mt5.mrpc.pro/OnSymbolTick');
    url.searchParams.set('symbolNames', symbolNamesForMrpcTick(feed.symbol));
    url.searchParams.set('id', feed.terminalId);
    url.searchParams.set('apikey', apiKey);
    let socket: WebSocket;
    try {
      socket = new Ws(url.toString(), { handshakeTimeout: 10_000 });
    } catch {
      this.logger.warn(`Could not open live tick stream for ${feed.symbol}; polling remains available.`);
      this.retry(feed);
      return;
    }
    feed.socket = socket;
    socket.on('message', (raw) => {
      if (feed.closed || feed.socket !== socket) return;
      let payload: { data?: { symbolTick?: { bid?: number; ask?: number; time?: number; symbol?: string } }; error?: unknown };
      try {
        const parsed: unknown = JSON.parse(String(raw));
        if (!parsed || typeof parsed !== 'object') {
          this.logger.warn(`Invalid live tick frame for ${feed.symbol}.`);
          return;
        }
        payload = parsed;
      } catch {
        this.logger.warn(`Invalid live tick frame for ${feed.symbol}.`);
        return;
      }
      if (payload.error) {
        this.logger.warn(`MetaRPC reported a live tick error for ${feed.symbol}; polling remains available.`);
        socket.close();
        return;
      }
      const tick = payload.data?.symbolTick;
      if (!tick || !tickSymbolMatches(feed.symbol, tick.symbol)
        || typeof tick.bid !== 'number' || typeof tick.ask !== 'number'
        || !Number.isFinite(tick.bid) || !Number.isFinite(tick.ask)
        || tick.bid <= 0 || tick.ask < tick.bid) return;
      const time = typeof tick.time === 'number' ? normalizeUnixSeconds(tick.time) : undefined;
      feed.tick = { bid: tick.bid, ask: tick.ask, ...(time ? { time } : {}) };
      feed.receivedAt = Date.now();
      for (const listener of feed.listeners) listener(feed.tick);
    });
    socket.on('error', () => {
      this.logger.warn(`Live tick stream failed for ${feed.symbol}; polling remains available.`);
      socket.terminate();
    });
    socket.on('close', () => {
      if (feed.closed || feed.socket !== socket) return;
      feed.socket = undefined;
      feed.tick = undefined;
      feed.receivedAt = undefined;
      this.retry(feed);
    });
  }

  private retry(feed: Feed) {
    if (feed.closed || feed.retryTimer) return;
    feed.retryTimer = setTimeout(() => {
      feed.retryTimer = undefined;
      this.connect(feed);
    }, RETRY_MS);
    feed.retryTimer.unref();
  }

  private scheduleIdle(feed: Feed) {
    if (feed.closed || feed.listeners.size > 0) return;
    if (feed.idleTimer) clearTimeout(feed.idleTimer);
    feed.idleTimer = setTimeout(() => this.dispose(feed), IDLE_MS);
    feed.idleTimer.unref();
  }

  private dispose(feed: Feed) {
    if (feed.closed) return;
    feed.closed = true;
    if (feed.idleTimer) clearTimeout(feed.idleTimer);
    if (feed.retryTimer) clearTimeout(feed.retryTimer);
    feed.release();
    this.feeds.delete(this.key(feed.terminalId, feed.symbol));
    feed.socket?.terminate();
    feed.listeners.clear();
  }

  private key(terminalId: string, symbol: string) {
    return JSON.stringify([terminalId.trim(), symbol.trim()]);
  }

  /** Builds MetaRPC OnSymbolTick WebSocket URL (server issues; mobile uses over HTTPS). */
  buildOnSymbolTickUrl(terminalId: string, symbol: string): string | undefined {
    const apiKey = this.config.get<string>('META_RPC_API_KEY');
    if (!apiKey?.trim()) return undefined;
    const id = terminalId.trim();
    const symbolNames = symbol.trim();
    if (!id || !symbolNames) return undefined;
    const url = new URL('wss://mt5.mrpc.pro/OnSymbolTick');
    url.searchParams.set('symbolNames', symbolNamesForMrpcTick(symbolNames));
    url.searchParams.set('id', id);
    url.searchParams.set('apikey', apiKey);
    return url.toString();
  }
}
