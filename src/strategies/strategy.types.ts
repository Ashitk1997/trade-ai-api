export const STRATEGY_IDS = [
  'AI_MOMENTUM',
  'EMA_CROSS',
  'RSI_REVERSION',
  'SMC_GOLD_PRO',
  'SMC_GOLD_CHALLENGE',
  'EMA_200_CROSS',
  'LIQUIDITY_SWEEP',
  'SRR_SCALP',
  'MSM_SCALP',
  'SIDEWAYS_BREAKOUT',
  'SIDEWAYS_BREAKOUT_V2',
  'SIDEWAYS_BREAKOUT_V3',
  'SILVER_BULLET',
  'VOLATILITY_BREAKOUT',
  'GOLD_SCALP',
  'GOLD_SCALP_2H4',
  'GOLD_SCALP_SWEEP',
  'GOLD_SCALP_H1',
  'GOLD_SCALP_M5',
  'RANGE_TRADING',
  'ZONE_BASKET',
  'CANDLE_PATTERN_CONFIRM',
  'BREAKOUT_RETEST_FIB',
  'MTF_TREND_FOLLOWING',
  'SMART_SR_BREAKOUT',
  'XAUUSD_MRPC_SCALP',
  'XAUUSD_MRPC_SWING',
  'XAUUSD_MRPC_SWING_H4',
  'XAUUSD_SESSION_BREAKOUT',
  'PDH_PDL_FVG_FIB',
  'PDH_PDL_BREAKOUT_FVG',
  'PDH_PDL_MID_SWEEP',
  'ICHIMOKU_CLOUD',
  'FVG_IFVG',
  'GOLD_EMA_40_75',
] as const;

export type StrategyId = (typeof STRATEGY_IDS)[number];

export function isStrategyId(value: string): value is StrategyId {
  return STRATEGY_IDS.some((id) => id === value);
}

/** Both PDH/PDL + FVG strategies: same engine, M15 broker candles and limit-order runner. */
export function isPdFvgStrategyId(value: string | undefined): boolean {
  return value === 'PDH_PDL_FVG_FIB' || value === 'PDH_PDL_BREAKOUT_FVG';
}

/** Strategies built on the previous broker day: closed M15 broker candles plus D1 candles (never public data). */
export function usesPdDayBars(value: string | undefined): boolean {
  return isPdFvgStrategyId(value) || value === 'PDH_PDL_MID_SWEEP';
}

export type TradeSignal = 'BUY' | 'SELL' | 'HOLD';

export interface PriceBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** MetaRPC bars: real UTC open time (time is broker server time). */
  timeUtc?: number;
}

export interface StrategyParams {
  movePercent?: number;
  fastPeriod?: number;
  slowPeriod?: number;
  emaTargetPeriod?: number;
  rsiPeriod?: number;
  oversold?: number;
  overbought?: number;
  stopLossPoints?: number;
  takeProfitPoints?: number;
  takeProfit2Points?: number;
  takeProfit3Points?: number;
  trailBufferPoints?: number;
  /** Peak-profit lock % for trailed SL in backtest / ladder sim (default 50). */
  trailPeakLockPct?: number;
  /** SL trail (sl-trail.ts): 1 = half closed at the first level and the SL of the rest at the entry. */
  slTrail?: number;
  /** 1 = trail rules anchor after TP1, 2 after TP2, 3 after TP3 */
  trailSlAfterTarget?: number;
  swingLeft?: number;
  swingRight?: number;
  minSweepPenetrationPoints?: number;
  minReclaimPoints?: number;
  minWickBodyRatio?: number;
  displacementMultiplier?: number;
  minFvgTicks?: number;
  tickSize?: number;
  slBufferTicks?: number;
  obToleranceTicks?: number;
  maxSpreadTicks?: number;
  h1SetupExpiryCandles?: number;
  m5EntryExpiryCandles?: number;
  stopLossPips?: number;
  rangeCandles?: number;
  sweepMinPoints?: number;
  reclaimMinPoints?: number;
  minBodyRatio?: number;
  slBufferPoints?: number;
  /** GOLD_SCALP / GOLD_SCALP_2H4: 1 = require two consecutive same-color H4 candles. */
  requireConsecutiveH4?: number;
  /** GOLD_SCALP_SWEEP: H4 bars used for prior high/low reference. */
  sweepLookback?: number;
  /** GOLD_SCALP_SWEEP: minimum penetration beyond prior level before reclaim counts. */
  minSweepPoints?: number;
  maxTradesPerDay?: number;
  sessionLondonStart?: number;
  sessionLondonEnd?: number;
  sessionNyStart?: number;
  sessionNyEnd?: number;
  enableNySession?: number;
  breakoutMinPoints?: number;
  confirmMinBodyRatio?: number;
  requireConfirmCandle?: number;
  confirmPullbackMaxPoints?: number;
  minRangePoints?: number;
  maxRangePoints?: number;
  cooldownBars?: number;
  useEmaFilter?: number;
  rangeLookback?: number;
  adxPeriod?: number;
  adxRangeMax?: number;
  adxBreakoutMin?: number;
  atrPeriod?: number;
  rangeMinAtr?: number;
  rangeMaxAtr?: number;
  rsiBuyMax?: number;
  rsiSellMin?: number;
  midPeriod?: number;
  emaSlowPeriod?: number;
  zoneAtr?: number;
  retestWindow?: number;
  slBufferAtr?: number;
  minStopPoints?: number;
  maxStopPoints?: number;
  atrMultiplier?: number;
  rewardMultiple?: number;
  silverStart?: number;
  silverEnd?: number;
  priorSessionStart?: number;
  mssBars?: number;
  fvgMinPoints?: number;
  donchianPeriod?: number;
  atrAvgBars?: number;
  slAtrMultiplier?: number;
  trailAtrMultiplier?: number;
  boundaryToleranceAtr?: number;
  minTouchSeparation?: number;
  minSupportTouches?: number;
  minResistanceTouches?: number;
  minWickRatio?: number;
  minRewardMultiple?: number;
  enableCandlestickConfirm?: number;
  maxPositionsOverride?: number;
  basketProfitTargetUsd?: number;
  basketMaxLossUsd?: number;
  breakoutBufferAtr?: number;
  maxTradesPerZone?: number;
  maxSpreadPoints?: number;
  rangeExpiryBars?: number;
  initialLot?: number;
  fibPivotBars?: number;
  fibTp1Level?: number;
  fibTp2Level?: number;
  fibTp3Level?: number;
  /** PDH/PDL FVG: buffer around prior day high/low (price points). */
  zoneBufferPoints?: number;
  minFvgPoints?: number;
  /** Fixed-range volume profile value area (0–1). */
  vpValueAreaPct?: number;
  vpBinCount?: number;
  /** 1 = fixed-range volume profile filter on TP3. */
  vpFilterEnabled?: number;
  pdDayMode?: number;
  maxReentriesPerFvg?: number;
  maxBuysPerDay?: number;
  maxSellsPerDay?: number;
  /** 0 = next candle open after confirm; 1 = level-cross (high/low ± ATR offset). */
  entryMode?: number;
  /** PDH/PDL Sweep + FVG (0/1 flags). */
  skipShortDays?: number;
  minTradingDayHours?: number;
  pendingExpiryCandles?: number;
  cancelPendingAtDayReset?: number;
  allowReentryAfterTp?: number;
  /** PDH/PDL sweep: optional cap, no target beyond entry ± N×risk (0 = off). */
  takeProfitR?: number;
  /** PDH/PDL sweep: Fib retracement levels (0 = PDH/PDL, 1 = FVG entry) for TP1–TP4. */
  tp1Fib?: number;
  tp2Fib?: number;
  tp3Fib?: number;
  tp4Fib?: number;
  /** PDH_PDL_BREAKOUT_FVG: exact SL and TP1–TP4 distances from the entry, in price points. */
  fixedStopPoints?: number;
  tp1Points?: number;
  tp2Points?: number;
  tp3Points?: number;
  tp4Points?: number;
  /** PDH/PDL sweep: Fib 0 anchor, 1 = PDH/PDL, 0 = day high/low so far. */
  fibAnchorPd?: number;
  /** PDH/PDL sweep: which target (1–4) closes the trade. */
  exitTarget?: number;
  /** FVG_IFVG: which entries are taken (1 = on, 0 = off). */
  enablePullback?: number;
  enableBreakaway?: number;
  enableIfvg?: number;
  /** PDH/PDL sweep: move SL to entry after a close N×risk in profit (0 = off). */
  breakEvenAtR?: number;
  /** GOLD_EMA_40_75: distance of the emergency SL from the entry, in price points. */
  emergencyStopPoints?: number;
  /** ICHIMOKU_CLOUD: line periods. */
  conversionPeriod?: number;
  basePeriod?: number;
  spanBPeriod?: number;
  displacement?: number;
  /** ICHIMOKU_CLOUD: 0 = both sides, 1 = BUY only, 2 = SELL only. */
  tradeSide?: number;
  showPdRange?: number;
  rangeHistoryDays?: number;
  showBullishFvg?: number;
  showBearishFvg?: number;
  showMitigatedZones?: number;
  showInvalidatedZones?: number;
  maxHistoricalZones?: number;
}

export type StrategyCatalogEngine = 'classic' | 'candlestick';

export interface StrategyDefinition {
  id: StrategyId | string;
  name: string;
  description: string;
  defaults: StrategyParams;
  /** Classic lab/backtest/auto-trade vs independent candlestick engine */
  engine?: StrategyCatalogEngine;
  /** Not in the Forex Strategies alerts. */
  noAlerts?: boolean;
}

export interface BacktestTrade {
  side: 'BUY' | 'SELL';
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  points: number;
}

export interface BacktestResult {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  barsUsed: number;
  trades: BacktestTrade[];
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  netPoints: number;
}

export interface LiveStrategyContext {
  strategyId: StrategyId;
  params: StrategyParams;
  symbol: string;
  ask: number;
  bid: number;
  referenceAsk?: number;
  bars?: PriceBar[];
  d1Bars?: PriceBar[];
  smcBars?: import('./smc/smc.types').SmcBarSet;
  emaBars?: { m5: PriceBar[]; m15: PriceBar[] };
  sweepBars?: import('./liquidity-sweep.strategy').SweepBarSet;
  sweepTimeframe?: number;
  goldScalpBars?: import('./gold-scalping.strategy').GoldScalpBarSet;
  goldScalpH1Bars?: import('./gold-scalping-h1.strategy').GoldScalpH1BarSet;
  goldScalpM5Bars?: import('./gold-scalping-m5.strategy').GoldScalpM5BarSet;
  mtfTrendBars?: import('./mtf-trend-following.strategy').MtfTrendBarSet;
  xauusdMrpcScalpBars?: import('./xauusd-mrpc-scalp/xauusd-mrpc-scalp.types').XauusdMrpcScalpBarSet;
}

export interface LiveSignalEvaluation {
  signal: TradeSignal;
  referenceAsk?: number;
  note?: string;
  /** Dedupes Telegram / alert fan-out for the same setup candle. */
  alertKey?: string;
  /** GOLD_SCALP: unix sec when the entry H4 bar opened. */
  setupEntryTime?: number;
  /** Seconds since the first price of the entry candle; missing while that candle has no price yet. */
  setupAgeSec?: number;
  /** Candle length of the signal in seconds: the entry window follows from it. */
  signalSec?: number;
  /** Real UTC from when the trailing SL of the backtest counts the price. */
  trailFromSec?: number;
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
  /** TP3 for messages only, when the trade itself closes before it. */
  messageTarget3?: number;
  /** With HOLD: a setup that waits for the price to break its entry. */
  pending?: {
    side: 'BUY' | 'SELL';
    key: string;
    entry: number;
    stopLoss: number;
    takeProfit1: number;
    takeProfit2: number;
    /** Candle time (broker server time for MetaRPC candles). */
    expiresAt: number;
  };
}

export interface ForwardTestResult {
  strategyId: StrategyId;
  symbol: string;
  signal: TradeSignal;
  ask?: number;
  bid?: number;
  referenceAsk?: number;
  note?: string;
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
}

export function utcDayKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}
