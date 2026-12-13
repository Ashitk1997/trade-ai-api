import { PriceBar } from '../strategy.types';

export const SMC_STRATEGY_ID = 'SMC_GOLD_PRO' as const;

/** MetaTrader timeframe values already used by the terminal history API. */
export const SMC_TF = {
  M5: 5,
  M15: 15,
  H1: 16385,
  H4: 16388,
} as const;

export const SMC_PERIOD_SEC = {
  M5: 5 * 60,
  M15: 15 * 60,
  H1: 60 * 60,
  H4: 4 * 60 * 60,
} as const;

export interface SmcParams {
  swingLeft: number;
  swingRight: number;
  displacementMultiplier: number;
  minFvgTicks: number;
  tickSize: number;
  slBufferTicks: number;
  obToleranceTicks: number;
  maxSpreadTicks: number;
  h1SetupExpiryCandles: number;
  m5EntryExpiryCandles: number;
  /** Price distance on XAUUSD. 10 → 10.00 away from entry. */
  stopLossPips: number;
  takeProfitPoints: number;
  takeProfit2Points: number;
}

export interface SmcBarSet {
  m5: PriceBar[];
  m15: PriceBar[];
  h1: PriceBar[];
  h4: PriceBar[];
}

export type SmcDirection = 'BULL' | 'BEAR';

export interface SwingPoint {
  id: string;
  index: number;
  confirmIndex: number;
  time: number;
  confirmTime: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

export interface StructureEvent {
  id: string;
  kind: 'BOS' | 'CHOCH';
  direction: SmcDirection;
  barIndex: number;
  confirmTime: number;
  breakPrice: number;
  brokenSwingId: string;
}

export interface LiquiditySweep {
  id: string;
  direction: 'SELL_SIDE' | 'BUY_SIDE';
  swingId: string;
  level: number;
  extreme: number;
  barIndex: number;
  confirmTime: number;
}

export interface FairValueGap {
  id: string;
  direction: SmcDirection;
  lower: number;
  upper: number;
  midpoint: number;
  startTime: number;
  confirmTime: number;
  displacementIndex: number;
  invalidated: boolean;
}

export interface OrderBlock {
  id: string;
  direction: SmcDirection;
  lower: number;
  upper: number;
  barIndex: number;
  confirmTime: number;
  eventId: string;
}

export interface SmcSignal {
  side: 'BUY' | 'SELL';
  confirmTime: number;
  confirmIndex: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  /** First target, 15 points from entry by default. */
  takeProfit1: number;
  /** Broker target, 20 points from entry by default. */
  takeProfit: number;
  reason: string;
  fvgId: string;
  sweepExtreme: number;
}

export interface SmcScanResult {
  signals: SmcSignal[];
  swings: { h4: SwingPoint[]; h1: SwingPoint[]; m15: SwingPoint[]; m5: SwingPoint[] };
  events: { h4: StructureEvent[]; h1: StructureEvent[]; m15: StructureEvent[] };
  sweeps: LiquiditySweep[];
  orderBlocks: OrderBlock[];
  fvgs: FairValueGap[];
  equilibrium?: { high: number; low: number; mid: number; confirmTime: number };
}

export const SMC_DEFAULTS: SmcParams = {
  swingLeft: 3,
  swingRight: 3,
  displacementMultiplier: 1.5,
  minFvgTicks: 2,
  tickSize: 0.01,
  slBufferTicks: 5,
  obToleranceTicks: 30,
  maxSpreadTicks: 80,
  h1SetupExpiryCandles: 8,
  m5EntryExpiryCandles: 12,
  stopLossPips: 10,
  takeProfitPoints: 15,
  takeProfit2Points: 20,
};
