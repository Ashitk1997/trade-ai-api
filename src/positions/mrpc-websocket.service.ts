import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type WebSocket from 'ws';
import { TerminalStreamRegistry } from '../brokers/terminal-stream-registry';
import { MrpcStreamName, MonitoredAccountContext } from './position.types';
import { parseMrpcEnvelope } from './mrpc-stream-parse.util';

const Ws = require('ws') as typeof import('ws');

const BASE_RETRY_MS = 2_000;
const MAX_RETRY_MS = 60_000;

export type MrpcStreamHandler = (stream: MrpcStreamName, data: Record<string, unknown>, context: MonitoredAccountContext) => void;

type StreamSocket = {
  name: MrpcStreamName;
  socket?: WebSocket;
  retryTimer?: NodeJS.Timeout;
  retryAttempt: number;
  closed: boolean;
};

type TerminalBundle = {
  context: MonitoredAccountContext;
  streams: Map<MrpcStreamName, StreamSocket>;
  release: () => void;
  closed: boolean;
};

@Injectable()
export class MrpcWebSocketService implements OnModuleDestroy {
  private readonly logger = new Logger(MrpcWebSocketService.name);
  private readonly bundles = new Map<string, TerminalBundle>();
  private handler?: MrpcStreamHandler;

  constructor(
    private readonly config: ConfigService,
    private readonly registry: TerminalStreamRegistry,
  ) {}

  onModuleDestroy() {
    for (const key of [...this.bundles.keys()]) this.detach(key);
  }

  setHandler(handler: MrpcStreamHandler | undefined) {
    this.handler = handler;
  }

  attach(context: MonitoredAccountContext) {
    const accountId = context.accountId.trim();
    const terminalId = context.terminalId.trim();
    if (!terminalId || !accountId) return;
    if (this.bundles.has(accountId)) return;

    const bundle: TerminalBundle = {
      context,
      streams: new Map(),
      release: () => undefined,
      closed: false,
    };
    bundle.release = this.registry.track(terminalId, () => this.detach(accountId));
    this.bundles.set(accountId, bundle);

    const streams: MrpcStreamName[] = [
      'OnTrade',
      'OnTradeTransaction',
      'OnPositionProfit',
      'OnPositionsAndPendingOrdersTickets',
      'OnConnectState',
    ];
    for (const name of streams) {
      const stream: StreamSocket = { name, retryAttempt: 0, closed: false };
      bundle.streams.set(name, stream);
      this.connectStream(bundle, stream);
    }
  }

  detach(accountId: string) {
    const key = accountId.trim();
    const bundle = this.bundles.get(key);
    if (!bundle || bundle.closed) return;
    bundle.closed = true;
    bundle.release();
    this.bundles.delete(key);
    for (const stream of bundle.streams.values()) {
      stream.closed = true;
      if (stream.retryTimer) clearTimeout(stream.retryTimer);
      stream.socket?.terminate();
    }
  }

  isAttached(accountId: string) {
    return this.bundles.has(accountId.trim());
  }

  private connectStream(bundle: TerminalBundle, stream: StreamSocket) {
    if (bundle.closed || stream.closed) return;
    const apiKey = this.config.get<string>('META_RPC_API_KEY')?.trim();
    if (!apiKey) {
      this.logger.warn('META_RPC_API_KEY is not set; position WebSocket streams are disabled.');
      return;
    }
    const url = this.buildUrl(stream.name, bundle.context.terminalId, apiKey);
    let socket: WebSocket;
    try {
      socket = new Ws(url.toString(), {
        handshakeTimeout: 12_000,
        headers: { APIKey: apiKey, id: bundle.context.terminalId },
      });
    } catch (error) {
      this.logger.warn(
        `Could not open ${stream.name} for terminal ${bundle.context.terminalId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.scheduleRetry(bundle, stream);
      return;
    }
    stream.socket = socket;
    socket.on('message', (raw) => {
      if (bundle.closed || stream.closed || stream.socket !== socket) return;
      let payload: unknown;
      try {
        payload = JSON.parse(String(raw));
      } catch {
        this.logger.warn(`Invalid ${stream.name} frame for terminal ${bundle.context.terminalId}.`);
        return;
      }
      const envelope = parseMrpcEnvelope(payload);
      if (envelope.error) {
        this.logger.warn(`MetaRPC ${stream.name} error for ${bundle.context.terminalId}; reconnecting.`);
        socket.close();
        return;
      }
      if (!envelope.data) return;
      stream.retryAttempt = 0;
      this.handler?.(stream.name, envelope.data, bundle.context);
    });
    socket.on('error', () => {
      this.logger.warn(`MetaRPC ${stream.name} socket error (${bundle.context.terminalId}).`);
      socket.terminate();
    });
    socket.on('close', () => {
      if (bundle.closed || stream.closed || stream.socket !== socket) return;
      stream.socket = undefined;
      this.scheduleRetry(bundle, stream);
    });
  }

  private scheduleRetry(bundle: TerminalBundle, stream: StreamSocket) {
    if (bundle.closed || stream.closed || stream.retryTimer) return;
    stream.retryAttempt += 1;
    const delay = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** Math.min(stream.retryAttempt - 1, 5));
    stream.retryTimer = setTimeout(() => {
      stream.retryTimer = undefined;
      this.connectStream(bundle, stream);
    }, delay);
    stream.retryTimer.unref();
  }

  private buildUrl(stream: MrpcStreamName, terminalId: string, apiKey: string) {
    const profitMs = Math.max(250, Number(this.config.get<string>('POSITION_PROFIT_STREAM_MS') ?? 500));
    const ticketsMs = Math.max(250, Number(this.config.get<string>('POSITION_TICKETS_STREAM_MS') ?? 500));
    const url = new URL(`wss://mt5.mrpc.pro/${stream}`);
    url.searchParams.set('id', terminalId);
    url.searchParams.set('apikey', apiKey);
    if (stream === 'OnPositionProfit') {
      url.searchParams.set('timerPeriodMilliseconds', String(profitMs));
    }
    if (stream === 'OnPositionsAndPendingOrdersTickets') {
      url.searchParams.set('timerPeriodMilliseconds', String(ticketsMs));
    }
    return url;
  }
}