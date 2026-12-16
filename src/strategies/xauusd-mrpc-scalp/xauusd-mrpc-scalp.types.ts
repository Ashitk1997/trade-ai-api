import { MT5_TF } from '../mt5-timeframes';
import { PriceBar } from '../strategy.types';

export const XAUUSD_MRPC_TF = {
  M1: 1,
  M5: 5,
  M15: 15,
  H1: 16385,
  H4: 16388,
  D1: MT5_TF.D1,
} as const;

export const XAUUSD_MRPC_PERIOD_SEC = {
  M1: 60,
  M5: 5 * 60,
  M15: 15 * 60,
  H1: 60 * 60,
  H4: 4 * 60 * 60,
  D1: 24 * 60 * 60,
} as const;

export type ScalpDirection = 'BUY' | 'SELL' | 'NO_TRADE' | 'HOLD';

export type ScalpSignalLifecycle =
  | 'NEW'
  | 'CONFIRMED'
  | 'ACTIVE'
  | 'TP1_HIT'
  | 'TP2_HIT'
  | 'TP3_HIT'
  | 'SL_HIT'
  | 'INVALIDATED'
  | 'EXPIRED';

export interface XauusdMrpcScalpBarSet {
  d1: PriceBar[];
  h4: PriceBar[];
  h1: PriceBar[];
  m15: PriceBar[];
  m5: PriceBar[];
  m1: PriceBar[];
}

export interface XauusdMrpcScalpStructuredSignal {
  symbol: string;
  timeframe: string;
  signal: 'BUY' | 'SELL' | 'NO_TRADE';
  confidence: number;
  entry: number | null;
  stopLoss: number | null;
  takeProfit: {
    tp1: number | null;
    tp2: number | null;
    tp3: number | null;
  };
  riskReward: number | null;
  marketTrend: string | null;
  marketStructure: string | null;
  liquidity: string | null;
  fvg: string | null;
  newsStatus: 'CLEAR' | 'BLOCKED' | 'WARNING' | 'UNKNOWN';
  reasons: string[];
  warnings: string[];
  createdAt: string;
  lifecycle?: ScalpSignalLifecycle;
  setupKey?: string;
}

export interface XauusdMrpcScalpSetup {
  side: 'BUY' | 'SELL';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  confidence: number;
  riskReward: number;
  marketTrend: string;
  marketStructure: string;
  liquidity: string;
  fvg: string;
  reasons: string[];
  warnings: string[];
  setupKey: string;
}

export interface XauusdMrpcScalpBacktestReport {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  netProfit: number;
  profitFactor: number;
  maxDrawdown: number;
  averageRiskReward: number;
  tp1HitRate: number;
  tp2HitRate: number;
  tp3HitRate: number;
  slHitRate: number;
}