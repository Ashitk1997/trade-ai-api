export type PositionSide = 'BUY' | 'SELL';

export type PositionLifecycleStatus = 'OPEN' | 'CLOSED';

export type InternalPositionEventType =
  | 'POSITION_OPENED'
  | 'POSITION_CLOSED'
  | 'POSITION_MODIFIED'
  | 'POSITION_PARTIALLY_CLOSED'
  | 'POSITION_PROFIT_UPDATED'
  | 'PENDING_ORDER_CREATED'
  | 'PENDING_ORDER_MODIFIED'
  | 'PENDING_ORDER_CANCELLED'
  | 'PENDING_ORDER_FILLED';

export type MrpcStreamName =
  | 'OnTrade'
  | 'OnTradeTransaction'
  | 'OnPositionProfit'
  | 'OnPositionsAndPendingOrdersTickets'
  | 'OnConnectState';

export interface MonitoredAccountContext {
  ownerId: string;
  accountId: string;
  terminalId: string;
  accountLogin: string;
  displayName?: string;
  brokerName: string;
}

export interface PositionSnapshotRow {
  accountId: string;
  ticket: number;
  positionId?: number;
  symbol: string;
  side: PositionSide;
  volume: number;
  priceOpen: number;
  priceCurrent?: number;
  stopLoss?: number;
  takeProfit?: number;
  profit?: number;
  swap?: number;
  commission?: number;
  openTime?: number;
  lastUpdatedAt: number;
  comment?: string;
  magicNumber?: number;
  status: PositionLifecycleStatus;
  displayName?: string;
  brokerName?: string;
  accountLogin?: string;
}

export interface PendingOrderSnapshotRow {
  accountId: string;
  ticket: number;
  symbol: string;
  side: PositionSide;
  volume: number;
  priceOpen: number;
  stopLoss?: number;
  takeProfit?: number;
  orderType?: string;
  lastUpdatedAt: number;
  comment?: string;
}

export interface PositionDashboardSummary {
  totalOpenPositions: number;
  totalBuyPositions: number;
  totalSellPositions: number;
  totalFloatingProfit: number;
  totalFloatingLoss: number;
  netFloatingPnl: number;
  totalPendingOrders: number;
  accounts: Array<{
    accountId: string;
    displayName?: string;
    openPositions: number;
    buyPositions: number;
    sellPositions: number;
    netFloatingPnl: number;
    pendingOrders: number;
  }>;
}

export interface PositionWsClientPayload {
  accountId: string;
  ticket: number;
  symbol?: string;
  side?: PositionSide;
  volume?: number;
  priceOpen?: number;
  priceCurrent?: number;
  stopLoss?: number;
  takeProfit?: number;
  profit?: number;
  swap?: number;
  commission?: number;
  openTime?: number;
  lastUpdatedAt?: number;
  comment?: string;
  eventType?: InternalPositionEventType;
}