import { ServiceUnavailableException } from '@nestjs/common';
import { BrokerPlatform } from './broker-account.schema';

export interface MetaRpcConnectInput {
  terminalId?: string;
  platform: BrokerPlatform;
  accountLogin: string;
  password: string;
  serverName: string;
  connectionMode: 'CLUSTER' | 'HOST';
  port?: number;
}

export interface MetaRpcConnectionResult {
  terminalId: string;
  terminalType?: string;
}

export interface MetaRpcHealth {
  isAlive: boolean;
  apiIsAlive: boolean;
  terminalIsConnectedToMtServer: boolean;
  errorMessage?: string;
}

export interface MetaRpcEnvelope<T> {
  data?: T;
  error?: {
    type?: string;
    errorCode?: string;
    errorMessage?: string;
    properties?: Array<{ errorArgKey?: string; errorArgValue?: string }>;
  };
  message?: string;
}

/**
 * A non-idempotent call (/OrderSend, /OrderClose) timed out or returned an unreadable body.
 * The broker may or may not have executed it. It is never resent automatically; callers must
 * check broker state (positions / pending orders) before doing anything else.
 */
export class MetaRpcUnknownOutcomeError extends ServiceUnavailableException {
  constructor(readonly path: string) {
    super(
      'The broker did not confirm this order in time and it was NOT resent. '
      + 'Check open positions and pending orders before trying again.',
    );
    this.name = 'MetaRpcUnknownOutcomeError';
  }
}

export class MetaRpcTerminalNotFoundError extends Error {
  constructor() {
    super('MetaRPC terminal ID was not found.');
    this.name = 'MetaRpcTerminalNotFoundError';
  }
}

export interface MetaRpcOrderSendInput {
  symbol: string;
  operation: string;
  volume: number;
  price?: number;
  stopLimitPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  comment?: string;
}

export interface MetaRpcOrderSendResult {
  returnedCode: number;
  returnedStringCode?: string;
  order?: number;
  deal?: number;
  volume?: number;
  price?: number;
}

export interface MetaRpcSymbolTick {
  bid: number;
  ask: number;
  time?: number;
}

export interface MetaRpcOpenedOrder {
  symbol: string;
}

export interface MetaRpcPositionInfo {
  ticket: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  priceOpen: number;
  /** Latest mark from broker / OpenedOrders (when provided). */
  priceCurrent?: number;
  priceClose?: number;
  stopLoss?: number;
  takeProfit?: number;
  profit?: number;
  comment?: string;
  magicNumber?: number;
  /** Display label for pending / stop orders from OpenedOrders. */
  orderType?: string;
  pending?: boolean;
  /** Unix seconds when the trade closed (history rows). */
  closedAt?: number;
}

export interface MetaRpcOrderModifyResult {
  returnedCode: number;
  returnedStringCode?: string;
}

export interface MetaRpcOrderCloseResult {
  returnedCode: number;
  returnedStringCode?: string;
}

export interface MetaRpcPriceBar {
  /** Broker server time (MT5 bar time), as unix seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Real UTC open time when MetaRPC provides it (time − timeUtc = server offset). */
  timeUtc?: number;
}

export interface MetaRpcAccountSummary {
  balance?: number;
  equity?: number;
  profit?: number;
  margin?: number;
  freeMargin?: number;
  currency?: string;
  marginMode?: 'HEDGING' | 'NETTING';
}

export interface MetaRpcSymbolSpec {
  symbol: string;
  point: number;
  tickSize: number;
  tickValue: number;
  contractSize: number;
  volumeMin: number;
  volumeMax: number;
  volumeStep: number;
  bid?: number;
  ask?: number;
  spreadPoints?: number;
  profitCurrency?: string;
  /** 'fallback' when built from fixed defaults because MetaRPC returned no specification. */
  source?: 'broker' | 'fallback';
}