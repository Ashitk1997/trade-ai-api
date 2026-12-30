import type { PriceBar } from '../../strategies/strategy.types';

export type { PriceBar };

export type LsfSide = 'BUY' | 'SELL';
/** PDH sweep (buy-side liquidity taken) leads to SELL setups; PDL sweep leads to BUY setups. */
export type LsfSweepDirection = 'PDH' | 'PDL';
export type LsfFvgDirection = 'BULLISH' | 'BEARISH';
export type LsfFvgStatus = 'ACTIVE' | 'MITIGATED' | 'INVALIDATED' | 'EXPIRED' | 'TRADED';
export type LsfOrderStatus = 'CREATED' | 'PENDING' | 'FILLED' | 'CANCELLED' | 'EXPIRED' | 'REJECTED';
export type LsfTradeExit = 'TP' | 'SL' | 'OPEN';
export type LsfDayMode = 'BROKER' | 'IST';
/**
 * SWEEP = fade the level: PDL wick → BUY, PDH wick → SELL.
 * BREAKOUT = follow the break: candle close below PDL → SELL, close above PDH → BUY.
 */
export type LsfSetupMode = 'SWEEP' | 'BREAKOUT';

export interface LsfSettings {
  setupMode: LsfSetupMode;
  /** BREAKOUT only: exact stop distance from the entry in price points. 0 = stop at the FVG edge. */
  fixedStopPoints: number;
  /** BREAKOUT only: TP1–TP4 as price points from the entry (Fib targets do not exist beyond PDH/PDL). */
  targetPoints: number[];
  /** BROKER = broker/server D1 candle boundaries; IST = India calendar day. */
  dayMode: LsfDayMode;
  /** Skip very short completed days (e.g. a broker's Sunday stub candle) when picking the previous day. */
  skipShortDays: boolean;
  minTradingDayHours: number;
  /** Maximum SL distance in price points (never above 10). */
  maxStopLossPoints: number;
  /** What to do when the FVG stop is wider than maxStopLossPoints. */
  oversizedStopAction: 'SKIP' | 'CLAMP';
  /** 0 = off. Minimum (TP − entry) / (entry − SL). */
  minRewardRisk: number;
  minFvgPoints: number;
  /** Pending limit expires after this many completed candles without a fill. */
  pendingExpiryCandles: number;
  maxBuySetupsPerDay: number;
  maxSellSetupsPerDay: number;
  cancelPendingAtDayReset: boolean;
  /** FVG stays tradable after a TP exit until a stop is hit, an invalidating close, or the day ends. */
  allowReentryAfterTp: boolean;
  /** Optional cap: no target beyond entry ± this many R. 0 = off. */
  takeProfitRewardMultiple: number;
  /**
   * Fib retracement levels for TP1–TP4, drawn like TradingView: 0 = the anchor (PDH for BUY / PDL for SELL),
   * 1 = the FVG entry. Target = anchor + level × (entry − anchor); defaults 0.786 / 0.618 / 0.5 / 0.382.
   */
  fibTargets: number[];
  /** Fib 0 anchor: PD = PDH / PDL; DAY = the current day's high (BUY) / low (SELL) so far. */
  fibAnchor: 'DAY' | 'PD';
  /** Which target (1–4) closes the trade (the broker order's TP). */
  exitTarget: number;
  /** Move SL to entry once a candle closes this many R in profit. 0 = off. */
  breakEvenAtR: number;
  /** SL trail (strategies/sl-trail.ts) in place of the break-even at R. */
  slTrail: boolean;
}

export interface LsfTradingDay {
  index: number;
  key: string;
  start: number;
  firstBarTime: number;
  lastBarClose: number;
  high: number;
  low: number;
  barCount: number;
  coverageSec: number;
  completed: boolean;
  short: boolean;
  /** First day of the M15 window without a D1 candle: its range is unreliable. */
  partial: boolean;
  source: 'D1' | 'M15';
}

export interface LsfDayLevels {
  dayIndex: number;
  dayKey: string;
  dayStart: number;
  pdh: number;
  pdl: number;
  previousDayKey: string;
  previousDayStart: number;
  source: 'D1' | 'M15';
}

export interface LsfSweep {
  sweepId: string;
  /** BREAKOUT = confirmed by a close beyond the level; absent for wick sweeps. */
  kind?: 'BREAKOUT';
  direction: LsfSweepDirection;
  dayKey: string;
  /** PDH or PDL that was swept. */
  level: number;
  /** Wick extreme of the sweep candle (same as sweepPrice). */
  wickExtreme: number;
  sweepPrice: number;
  penetration: number;
  candleTime: number;
  /** Close time of the sweep candle: when the sweep is confirmed. */
  confirmedAt: number;
  barIndex: number;
}

export interface LsfFvg {
  fvgId: string;
  direction: LsfFvgDirection;
  sweepId: string;
  dayKey: string;
  high: number;
  low: number;
  /** Open time of the first candle of the 3-candle pattern. */
  firstCandleTime: number;
  /** Open time of the third (confirming) candle. */
  createdTime: number;
  /** Close time of the third candle. */
  confirmedAt: number;
  barIndex: number;
  status: LsfFvgStatus;
  statusReason?: string;
  mitigatedAt?: number;
  invalidatedAt?: number;
  expiredAt?: number;
  tradedAt?: number;
  /** Why no signal was created when the FVG formed. */
  blockedReason?: LsfSkipReason;
}

export interface LsfOrderState {
  status: LsfOrderStatus;
  createdAt: number;
  filledAt?: number;
  fillPrice?: number;
  closedAt?: number;
  reason?: string;
  /** Completed candles since creation while pending. */
  candlesElapsed: number;
}

export interface LsfTradeState {
  exit: LsfTradeExit;
  exitTime?: number;
  exitPrice?: number;
  points?: number;
  /** SL and TP could both have been hit inside one candle. */
  ambiguous: boolean;
  resolution?: 'LTF' | 'CONSERVATIVE';
  /** The trade was closed by the break-even stop (SL moved to entry). */
  breakEven?: boolean;
  /** SL trail: points of the half closed at the step and of the rest (`points` counts them half and half). */
  parts?: { step: number; rest: number };
  /** Best price reached while the trade was open (before the exit), and its distance from the fill. */
  maxFavorablePrice?: number;
  maxFavorablePoints?: number;
  /** TP1–TP4 touched while the trade was open. */
  targetsHit?: boolean[];
}

export interface LsfSignal {
  signalId: string;
  fvgId: string;
  sweepId: string;
  side: LsfSide;
  dayKey: string;
  sequence: number;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  riskPoints: number;
  rewardPoints: number;
  rewardRisk: number;
  stopClamped: boolean;
  /** TP1–TP4 (Fib retracement of entry ↔ PDH/PDL, optionally capped at N×R); takeProfit is the exit target among them. */
  takeProfits: number[];
  /** FIB = Fib level of the entry→PDH/PDL leg; R_MULTIPLE = capped by takeProfitRewardMultiple. */
  takeProfitSource: 'FIB' | 'R_MULTIPLE' | 'POINTS';
  /** Original FVG stop (stopLoss moves to entry at break-even). */
  initialStopLoss: number;
  /** Close time of the candle that moved the stop to entry. */
  breakEvenAt?: number;
  /** SL trail: where half is closed, and the candle that reached it. */
  stepTarget?: number;
  stepAt?: number;
  createdAt: number;
  createdBarIndex: number;
  filledBarIndex?: number;
  order: LsfOrderState;
  trade?: LsfTradeState;
}

export type LsfSkipReason =
  | 'MIN_FVG_SIZE'
  | 'TP_NOT_BEYOND_ENTRY'
  | 'DAILY_LIMIT'
  | 'SIDE_BUSY'
  | 'STOP_TOO_WIDE'
  | 'RR_TOO_LOW';

export interface LsfSkippedSetup {
  time: number;
  side: LsfSide;
  fvgId?: string;
  reason: LsfSkipReason;
  detail: string;
}

export type LsfEventType =
  | 'DAY_RESET'
  | 'SWEEP'
  | 'FVG'
  | 'SIGNAL'
  | 'SKIP'
  | 'FILL'
  | 'EXIT'
  | 'BREAK_EVEN'
  | 'ORDER_CANCELLED'
  | 'ORDER_EXPIRED'
  | 'FVG_MITIGATED'
  | 'FVG_INVALIDATED'
  | 'FVG_EXPIRED';

export interface LsfEvent {
  time: number;
  type: LsfEventType;
  refId?: string;
  message: string;
}

export type LsfLtfOutcome = 'SL' | 'TP' | 'NONE';

export interface LsfLtfQuery {
  barTime: number;
  periodSec: number;
  side: LsfSide;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  /** The limit order filled inside this candle: only touches after the fill count. */
  fillOnThisBar: boolean;
  spreadPoints: number;
}

/** Returns which level lower-timeframe data shows first, or null when it cannot tell. */
export type LsfLtfResolver = (query: LsfLtfQuery) => LsfLtfOutcome | null;

export interface LsfEngineOptions {
  /** Price points added to bid candles for ask-side checks. */
  spreadPoints?: number;
  /** Adverse price points on stop exits. */
  slippagePoints?: number;
  ltfResolver?: LsfLtfResolver;
  /** Marks the last trading day completed once this time passes its end. */
  nowSec?: number;
  periodSec?: number;
  /** Backtest only: a tighter SL limit than settings.maxStopLossPoints. Wider stops are moved in, narrower ones stay. */
  maxStopLossPoints?: number;
}

export interface LsfEngineInput {
  symbol: string;
  /** Completed signal-timeframe candles only (bid prices). */
  bars: PriceBar[];
  /** Daily candles from the broker; may include the forming day (only completed days are used for levels). */
  d1?: PriceBar[];
  settings: LsfSettings;
  options?: LsfEngineOptions;
}

export interface LsfEngineResult {
  symbol: string;
  periodSec: number;
  days: LsfTradingDay[];
  levels: Array<LsfDayLevels | null>;
  sweeps: LsfSweep[];
  fvgs: LsfFvg[];
  signals: LsfSignal[];
  skipped: LsfSkippedSetup[];
  events: LsfEvent[];
}
