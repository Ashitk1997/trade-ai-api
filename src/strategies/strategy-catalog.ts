import { CANDLESTICK_STRATEGY_CATALOG } from '../candlestick-strategies/candlestick-strategy.catalog';
import { isCandlestickStrategyId } from '../candlestick-strategies/candlestick-strategy.types';
import { StrategyDefinition, StrategyId } from './strategy.types';

/** Shown in Chart, Backtest, Auto-trade, and assignment pickers. */
export const VISIBLE_STRATEGY_IDS = [
  'GOLD_SCALP',
  'GOLD_SCALP_H1',
  'GOLD_SCALP_M5',
  'GOLD_SCALP_2H4',
  'GOLD_SCALP_SWEEP',
  'EMA_CROSS',
  'EMA_200_CROSS',
  'SMC_GOLD_CHALLENGE',
  'RANGE_TRADING',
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
] as const satisfies readonly StrategyId[];

const visibleSet = new Set<string>(VISIBLE_STRATEGY_IDS);

export function isVisibleStrategyId(id: string): boolean {
  return visibleSet.has(id);
}

export function visibleStrategyCatalog(): StrategyDefinition[] {
  return VISIBLE_STRATEGY_IDS.map((id) => getStrategyDefinition(id)).filter(
    (row): row is StrategyDefinition => row !== undefined,
  );
}

/** Chart / Telegram watch default timeframe (minutes). */
export function defaultAutoTradeTimeframe(strategyId: StrategyId): number {
  switch (strategyId) {
    case 'GOLD_SCALP':
    case 'GOLD_SCALP_2H4':
    case 'GOLD_SCALP_SWEEP':
      return 240;
    case 'GOLD_SCALP_H1':
      return 60;
    case 'GOLD_SCALP_M5':
      return 5;
    case 'SMC_GOLD_CHALLENGE':
    case 'SMC_GOLD_PRO':
      return 15;
    case 'EMA_200_CROSS':
    case 'AI_MOMENTUM':
    case 'EMA_CROSS':
    case 'RANGE_TRADING':
      return 5;
    case 'BREAKOUT_RETEST_FIB':
      return 15;
    case 'MTF_TREND_FOLLOWING':
      return 5;
    case 'SMART_SR_BREAKOUT':
      return 15;
    case 'XAUUSD_MRPC_SCALP':
      return 5;
    case 'XAUUSD_MRPC_SWING':
      return 16385;
    case 'XAUUSD_MRPC_SWING_H4':
      return 16388;
    case 'XAUUSD_SESSION_BREAKOUT':
    case 'PDH_PDL_FVG_FIB':
    case 'PDH_PDL_BREAKOUT_FVG':
    case 'PDH_PDL_MID_SWEEP':
      return 15;
    default:
      return 15;
  }
}

const RISK_DEFAULT = {
  stopLossPoints: 5,
  takeProfitPoints: 10,
  takeProfit2Points: 20,
  takeProfit3Points: 30,
  trailBufferPoints: 2,
  trailSlAfterTarget: 2,
} as const;

export const STRATEGY_CATALOG: StrategyDefinition[] = [
  {
    id: 'AI_MOMENTUM',
    name: 'AI Momentum',
    description: 'Enters when price breaks a reference band by a configured percentage.',
    defaults: { movePercent: 0.05, ...RISK_DEFAULT },
  },
  {
    id: 'EMA_CROSS',
    name: 'EMA Cross',
    description: 'Buys when the fast EMA crosses above the slow EMA; sells on the opposite cross.',
    defaults: { fastPeriod: 9, slowPeriod: 21, ...RISK_DEFAULT },
  },
  {
    id: 'RSI_REVERSION',
    name: 'RSI Reversion',
    description: 'Buys when RSI is oversold and sells when RSI is overbought.',
    defaults: {
      rsiPeriod: 14,
      oversold: 30,
      overbought: 70,
      ...RISK_DEFAULT,
    },
  },
  {
    id: 'EMA_200_CROSS',
    name: 'EMA 20/50 → 200',
    description: 'M5 and M15. EMA 20 crossing above EMA 50 is a buy; crossing below is a sell. TP1–TP3 split the distance from entry to EMA 200 (⅓ each; TP3 = EMA 200).',
    defaults: {
      fastPeriod: 20,
      slowPeriod: 50,
      emaTargetPeriod: 200,
      stopLossPoints: 10,
      takeProfitPoints: 15,
      takeProfit2Points: 25,
      takeProfit3Points: 40,
      trailBufferPoints: 2,
      trailSlAfterTarget: 2,
    },
  },
  {
    id: 'LIQUIDITY_SWEEP',
    name: 'Liquidity Sweep',
    description:
      'Selective liquidity sweeps on the chart timeframe. Structural SL beyond the sweep wick; point targets below override chart TP unless you leave defaults.',
    defaults: {
      swingLeft: 5,
      swingRight: 5,
      tickSize: 0.01,
      slBufferTicks: 5,
      minSweepPenetrationPoints: 2,
      minReclaimPoints: 1.5,
      minWickBodyRatio: 1.35,
      stopLossPoints: 10,
      takeProfitPoints: 10,
      takeProfit2Points: 15,
      takeProfit3Points: 25,
      trailBufferPoints: 2,
      trailSlAfterTarget: 2,
    },
  },
  {
    id: 'MSM_SCALP',
    name: 'MSM Scalp',
    description:
      'Session M1 scalper with confirmed setups only: sweep-reclaim fades and breakouts need a second candle + EMA trend. London + NY (IST). Auto trade takes the trades of the backtest: same entry, SL and targets, and an SL that keeps 50% of the best move.',
    defaults: {
      rangeCandles: 4,
      breakoutMinPoints: 0.45,
      sweepMinPoints: 1.4,
      reclaimMinPoints: 0.85,
      minBodyRatio: 0.45,
      confirmMinBodyRatio: 0.4,
      requireConfirmCandle: 1,
      confirmPullbackMaxPoints: 0.35,
      minRangePoints: 0.6,
      maxRangePoints: 6,
      cooldownBars: 3,
      maxTradesPerDay: 5,
      useEmaFilter: 1,
      fastPeriod: 9,
      slowPeriod: 21,
      sessionLondonStart: 12.5,
      sessionLondonEnd: 16.5,
      sessionNyStart: 18.5,
      sessionNyEnd: 22.5,
      enableNySession: 1,
      stopLossPoints: 4,
      takeProfitPoints: 6,
      takeProfit2Points: 10,
      takeProfit3Points: 14,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'SRR_SCALP',
    name: 'SRR Scalp',
    description:
      'Session range rejection (London + NY, IST). Opening-range sweep + reclaim; stop and targets use your Risk & exits (points from entry). Auto trade takes the trades of the backtest: same entry, SL and targets, and an SL that keeps 50% of the best move.',
    defaults: {
      rangeCandles: 6,
      sweepMinPoints: 2,
      reclaimMinPoints: 1,
      minBodyRatio: 0.5,
      slBufferPoints: 0.5,
      maxTradesPerDay: 4,
      sessionLondonStart: 12.5,
      sessionLondonEnd: 16.5,
      sessionNyStart: 19,
      sessionNyEnd: 23,
      enableNySession: 1,
      stopLossPoints: 4,
      takeProfitPoints: 8,
      takeProfit2Points: 12,
      takeProfit3Points: 16,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'SIDEWAYS_BREAKOUT',
    name: 'Sideways + Breakout Pro',
    description:
      'M5. Trades a 20-candle range while ADX is below 20, then confirmed breakout retests. Fixed stop 10 points, target 20 points (1:2). Max 5 trades per day.',
    defaults: {
      rangeLookback: 20,
      adxPeriod: 14,
      adxRangeMax: 20,
      adxBreakoutMin: 20,
      atrPeriod: 14,
      rangeMinAtr: 0.8,
      rangeMaxAtr: 4,
      rsiPeriod: 14,
      rsiBuyMax: 45,
      rsiSellMin: 55,
      fastPeriod: 9,
      midPeriod: 15,
      emaSlowPeriod: 200,
      zoneAtr: 0.25,
      minWickBodyRatio: 0.8,
      retestWindow: 6,
      maxTradesPerDay: 5,
      stopLossPoints: 10,
      takeProfitPoints: 20,
      takeProfit2Points: 20,
      takeProfit3Points: 20,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'SIDEWAYS_BREAKOUT_V2',
    name: 'Sideways + Breakout Pro V2',
    description:
      'M5. Same range and breakout retest rules, with a zone stop. Range stop sits beyond the range by 0.10 ATR. Breakout stop sits beyond the retest wick or the breakout level. Risk is clamped from 1 to 20 points and the target is 2R.',
    defaults: {
      rangeLookback: 20,
      adxPeriod: 14,
      adxRangeMax: 20,
      adxBreakoutMin: 20,
      atrPeriod: 14,
      rangeMinAtr: 0.8,
      rangeMaxAtr: 4,
      rsiPeriod: 14,
      rsiBuyMax: 45,
      rsiSellMin: 55,
      fastPeriod: 9,
      midPeriod: 15,
      emaSlowPeriod: 200,
      zoneAtr: 0.25,
      slBufferAtr: 0.1,
      minStopPoints: 1,
      maxStopPoints: 20,
      minWickBodyRatio: 0.8,
      retestWindow: 6,
      maxTradesPerDay: 20,
      stopLossPoints: 10,
      takeProfitPoints: 20,
      takeProfit2Points: 20,
      takeProfit3Points: 20,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'SIDEWAYS_BREAKOUT_V3',
    name: 'Sideways + Breakout Pro V3',
    description:
      'M5. Same range and breakout retest rules. Stop is the signal-candle ATR times 2, clamped from 1 to 30 points. Target is twice that risk.',
    defaults: {
      rangeLookback: 20,
      adxPeriod: 14,
      adxRangeMax: 20,
      adxBreakoutMin: 20,
      atrPeriod: 14,
      atrMultiplier: 2,
      rangeMinAtr: 0.8,
      rangeMaxAtr: 4,
      rsiPeriod: 14,
      rsiBuyMax: 45,
      rsiSellMin: 55,
      fastPeriod: 9,
      midPeriod: 15,
      emaSlowPeriod: 200,
      zoneAtr: 0.25,
      minStopPoints: 1,
      maxStopPoints: 30,
      rewardMultiple: 2,
      minWickBodyRatio: 0.8,
      retestWindow: 6,
      maxTradesPerDay: 20,
      stopLossPoints: 10,
      takeProfitPoints: 20,
      takeProfit2Points: 20,
      takeProfit3Points: 20,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'SILVER_BULLET',
    name: 'ICT Silver Bullet',
    description:
      'XAUUSD. Entries only from 6:30pm to 7:30pm IST. Sweeps the Asia/London high or low, waits for a shift and a fair value gap, then enters the retest. Stop is beyond the sweep. Target is 2R.',
    defaults: {
      silverStart: 18.5,
      silverEnd: 19.5,
      priorSessionStart: 5.5,
      mssBars: 6,
      fvgMinPoints: 0.2,
      slBufferPoints: 0.3,
      rewardMultiple: 2,
      maxTradesPerDay: 2,
      stopLossPoints: 10,
      takeProfitPoints: 15,
      takeProfit2Points: 20,
      takeProfit3Points: 30,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'VOLATILITY_BREAKOUT',
    name: 'Volatility Breakout + ATR',
    description:
      'M5 or M15. Buys a close above the 20-candle Donchian high and sells a close below the low, only when ATR is above its previous 5-candle average. Initial stop is 1.5 ATR. The backtest trails at 2 ATR so a trend can run past 2R.',
    defaults: {
      donchianPeriod: 20,
      atrPeriod: 14,
      atrAvgBars: 5,
      slAtrMultiplier: 1.5,
      trailAtrMultiplier: 2,
      rewardMultiple: 2,
      stopLossPoints: 10,
      takeProfitPoints: 20,
      takeProfit2Points: 30,
      takeProfit3Points: 40,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'GOLD_SCALP',
    name: 'Gold Scalping',
    description:
      'H4 entry chart. Red H4 close → sell at next H4 open; green H4 close → buy. Target = 50% of that signal candle (mid of high/low). SL = last H1 inside signal H4 ± slBufferPoints; if that risk exceeds stopLossPoints (default 10), SL is capped at 10 points from entry. TP1–TP3 are structural (50% mid + multiples). Auto trade takes the trades of the backtest: same entry, SL and targets, and an SL that keeps 50% of the best move.',
    defaults: {
      requireConsecutiveH4: 0,
      slBufferPoints: 1,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
      trailBufferPoints: 2,
      trailSlAfterTarget: 3,
    },
  },
  {
    id: 'GOLD_SCALP_H1',
    name: 'Gold Scalping (H1)',
    description:
      'H1 chart. Red H1 close → sell at next H1 open; green → buy. TP = 50% mid of signal H1; SL = last M15 inside that H1 ± slBufferPoints (10 pt cap). TP1–TP3 mid-ladder same as H4 Gold Scalping. requireConsecutiveH4 = 1 → two consecutive closed H1 same color. Auto trade takes the trades of the backtest: same entry, SL and targets, and an SL that keeps 50% of the best move.',
    defaults: {
      requireConsecutiveH4: 0,
      slBufferPoints: 1,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
      trailBufferPoints: 2,
      trailSlAfterTarget: 3,
    },
  },
  {
    id: 'GOLD_SCALP_M5',
    name: 'Gold Scalping (M5)',
    description:
      'M5 chart. Red M5 close → sell at next M5 open; green → buy. TP = 50% mid of signal M5; SL = last M1 inside that M5 ± slBufferPoints (10 pt cap). TP1–TP3 use the same midpoint ladder as Gold Scalping. Auto trade takes the trades of the backtest: same entry, SL and targets, and an SL that keeps 50% of the best move.',
    defaults: {
      requireConsecutiveH4: 0,
      slBufferPoints: 1,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
      trailBufferPoints: 2,
      trailSlAfterTarget: 3,
    },
  },
  {
    id: 'GOLD_SCALP_2H4',
    name: 'Gold Scalping (2× H4 Confirm)',
    description:
      'Same as Gold Scalping (red H4 → sell, green H4 → buy at next H4 open) but requires two consecutive closed H4 candles of the same color before entry. SL/TP ladder unchanged. Auto trade takes the trades of the backtest: same entry, SL and targets, and an SL that keeps 50% of the best move.',
    defaults: {
      requireConsecutiveH4: 1,
      slBufferPoints: 1,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
      trailBufferPoints: 2,
      trailSlAfterTarget: 3,
    },
  },
  {
    id: 'GOLD_SCALP_SWEEP',
    name: 'Gold Scalp Sweep',
    description:
      'H4 entry chart (no red/green rule). Buy when signal H4 sweeps the prior lookback low and closes back above it; sell on high sweep + close below. Entry = next H4 open. SL = last H1 inside signal H4 ± slBufferPoints (10 pt cap). TP1–TP3 = signal H4 mid + multiples — same ladder as Gold Scalping. Auto trade takes the trades of the backtest: same entry, SL and targets, and an SL that keeps 50% of the best move.',
    defaults: {
      sweepLookback: 1,
      minSweepPoints: 0.5,
      slBufferPoints: 1,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
      trailBufferPoints: 2,
      trailSlAfterTarget: 3,
    },
  },
  {
    id: 'SMC_GOLD_CHALLENGE',
    name: 'SMC Gold Challenge',
    description:
      'XAUUSD Smart Money (CHOCH, BOS, Order Block, FVG). H4 bias → H1 sweep + OB → M15/M5 FVG entry. Capital plan $100→$1000, $500→$5000, or $1000→$10000: 100-pip SL, daily target & lots from IST table (20 days).',
    defaults: {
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
      stopLossPoints: 10,
      takeProfitPoints: 15,
      takeProfit2Points: 20,
      takeProfit3Points: 30,
      trailBufferPoints: 2,
      trailSlAfterTarget: 2,
    },
  },
  {
    id: 'RANGE_TRADING',
    name: 'Range Trading (XAUUSD M5)',
    description:
      'M5 range trading with 40-candle S/R detection, ATR bounds, touch+rejection entries, opposite-boundary targets, and breakout invalidation. Default paper lot 0.01.',
    defaults: {
      rangeLookback: 40,
      atrPeriod: 14,
      rangeMinAtr: 2,
      rangeMaxAtr: 8,
      boundaryToleranceAtr: 0.25,
      minTouchSeparation: 3,
      minSupportTouches: 2,
      minResistanceTouches: 2,
      minWickRatio: 0.4,
      minBodyRatio: 0.15,
      minRewardMultiple: 1.5,
      slBufferAtr: 0.25,
      breakoutBufferAtr: 0.25,
      maxTradesPerZone: 3,
      maxSpreadPoints: 0.5,
      rangeExpiryBars: 80,
      initialLot: 0.01,
      stopLossPoints: 10,
      takeProfitPoints: 15,
      takeProfit2Points: 15,
      takeProfit3Points: 15,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'BREAKOUT_RETEST_FIB',
    name: 'M15 Breakout Retest (Fib)',
    description:
      'M15. Range breakout + retest → BUY/SELL. Targets from 2–3 swing resistances (buy) or supports (sell); Fib drawn from range extreme to the last level — TP1–TP3 = those levels or 38.2% / 61.8% / 100%. SL 10 pts.',
    defaults: {
      rangeLookback: 20,
      atrPeriod: 14,
      zoneAtr: 0.25,
      retestWindow: 8,
      fibPivotBars: 2,
      fibTp1Level: 0.382,
      fibTp2Level: 0.618,
      fibTp3Level: 1,
      maxTradesPerDay: 10,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
      trailBufferPoints: 2,
      trailSlAfterTarget: 2,
    },
  },
  {
    id: 'PDH_PDL_FVG_FIB',
    name: 'PDH/PDL Liquidity Sweep + FVG',
    description:
      'M15. Previous day high/low from broker D1 (IST optional; short Sunday candle skipped). PDL wick sweep → later bullish FVG → BUY LIMIT at FVG high, SL FVG low. PDH wick sweep → later bearish FVG → SELL LIMIT at FVG low, SL FVG high. TP1–TP4 = Fib retracement 0.786 / 0.618 / 0.5 / 0.382 with 0 at PDH (BUY) / PDL (SELL) and 1 at the FVG entry (exit at TP2 by default); SL moves to entry after a close at +1R. SL is the FVG edge, at most 10 pts (a wider SL is moved to 10). 1 BUY + 1 SELL setup per day; pending expires after 30 candles or at day reset.',
    defaults: {
      pdDayMode: 0,
      skipShortDays: 1,
      minTradingDayHours: 6,
      maxStopPoints: 10,
      minRewardMultiple: 0,
      minFvgPoints: 1,
      pendingExpiryCandles: 30,
      maxBuysPerDay: 1,
      maxSellsPerDay: 1,
      cancelPendingAtDayReset: 1,
      allowReentryAfterTp: 1,
      takeProfitR: 0,
      tp1Fib: 0.786,
      tp2Fib: 0.618,
      tp3Fib: 0.5,
      tp4Fib: 0.382,
      fibAnchorPd: 1,
      exitTarget: 2,
      breakEvenAtR: 1,
      showPdRange: 1,
      rangeHistoryDays: 5,
      showBullishFvg: 1,
      showBearishFvg: 1,
      showMitigatedZones: 1,
      showInvalidatedZones: 1,
      maxHistoricalZones: 30,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
    },
  },
  {
    id: 'PDH_PDL_BREAKOUT_FVG',
    name: 'PDH/PDL Breakout + FVG',
    description:
      'M15. Candle close below the previous day low → later bearish FVG → SELL LIMIT at FVG low. Close above the previous day high → later bullish FVG → BUY LIMIT at FVG high. A wick alone does not count. SL 10 pts from entry; TP1–TP4 = 10 / 20 / 30 / 40 pts (exit at TP2 by default); SL moves to entry after a close at +1R. 1 BUY + 1 SELL per day; pending expires after 30 candles or at day reset.',
    defaults: {
      pdDayMode: 0,
      skipShortDays: 1,
      minTradingDayHours: 6,
      fixedStopPoints: 10,
      tp1Points: 10,
      tp2Points: 20,
      tp3Points: 30,
      tp4Points: 40,
      exitTarget: 2,
      breakEvenAtR: 1,
      minFvgPoints: 1,
      pendingExpiryCandles: 30,
      maxBuysPerDay: 1,
      maxSellsPerDay: 1,
      cancelPendingAtDayReset: 1,
      allowReentryAfterTp: 1,
      showPdRange: 1,
      rangeHistoryDays: 5,
      showBullishFvg: 1,
      showBearishFvg: 1,
      showMitigatedZones: 1,
      showInvalidatedZones: 1,
      maxHistoricalZones: 30,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
    },
  },
  {
    id: 'PDH_PDL_MID_SWEEP',
    name: 'PDH/PDL 50% Sweep',
    description:
      'XAUUSD · M15. Previous day high (PDH), low (PDL) and their 50% level from the broker D1 candle (short Sunday candle skipped). SELL: a candle that opens above the 50% level, takes the PDH with its wick and closes back below the PDH. BUY: a candle that opens below the 50% level, takes the PDL with its wick and closes back above the PDL. Entry at that candle close. SL 10 pts from entry; TP1 = 50% level (half closed, SL moves to entry); TP2 = PDL for a SELL, PDH for a BUY. One trade at a time, no daily limit.',
    defaults: {
      pdDayMode: 0,
      skipShortDays: 1,
      minTradingDayHours: 6,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
    },
  },
  {
    id: 'ICHIMOKU_CLOUD',
    name: 'Ichimoku Cloud',
    description:
      'Any symbol, any timeframe (9/26/52/26, as on TradingView). BUY at the close of the candle on which leading span A crosses above leading span B, SELL when it crosses below. SL at the low (BUY) or high (SELL) of the candle before. The target is the opposite cross: it closes the whole trade and opens the other side. No alerts yet.',
    noAlerts: true,
    defaults: {
      conversionPeriod: 9,
      basePeriod: 26,
      spanBPeriod: 52,
      displacement: 26,
      tradeSide: 0,
      maxTradesPerDay: 0,
    },
  },
  {
    id: 'GOLD_EMA_40_75',
    name: 'Gold 40/75 EMA',
    description:
      'Gold only, M15. BUY at the close of the candle on which EMA 40 crosses above EMA 75, SELL when it crosses below. The opposite cross closes the whole trade and opens the other side. No fixed target. SL: you set it, 50 points from the entry by default (0.01 lot: about $50). Wins only about 3 trades in 10; the profit comes from a few long trends. No alerts yet.',
    noAlerts: true,
    defaults: { emergencyStopPoints: 50 },
  },
  {
    id: 'XAUUSD_SESSION_BREAKOUT',
    name: 'XAUUSD Session Breakout PRO',
    description:
      'M15 only. IST seasonal session boxes: Nov–Mar at 03:30 & 12:30; Apr–Oct at 02:30 & 11:30. BUY on high break, SELL on low break. Max SL = 10 price points from entry (tighter session extreme wins). TP1–TP3 = 100 / 150 / 200 pips.',
    defaults: {
      stopLossPoints: 10,
      takeProfitPoints: 100,
      takeProfit2Points: 150,
      takeProfit3Points: 200,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'SMART_SR_BREAKOUT',
    name: 'XAUUSD Smart S/R Breakout Pro',
    description:
      'TradingView parity: 4H+1H+15M swing pivots, breakout of prior nearest S/R, optional 4H+1H EMA 50/200 trend filter. TP1 = next MTF level, TP2/TP3 = 1:2 and 1:3 RR. The exit is the one you choose (TP1, TP2, TP3 or trailing SL), the same in the backtest and in auto trade.',
    defaults: {
      swingLeft: 5,
      swingRight: 5,
      zoneAtr: 0.15,
      slBufferAtr: 0.15,
      useEmaFilter: 0,
      fastPeriod: 50,
      slowPeriod: 200,
      breakoutMinPoints: 0,
      rewardMultiple: 2,
      minRewardMultiple: 3,
      stopLossPoints: 5,
      takeProfitPoints: 10,
      takeProfit2Points: 20,
      takeProfit3Points: 30,
      trailBufferPoints: 2,
      trailSlAfterTarget: 2,
    },
  },
  {
    id: 'MTF_TREND_FOLLOWING',
    name: 'MTF Trend Following Strategy',
    description:
      'XAUUSD EC Markets · MT5. Entry M5, setup M15, trend H4+H1 (EMA 9/15 + HH/HL or LH/LL). M15 pullback to EMAs, M5 candle confirm, enter next M5 open. SL 1.00 · TP 1.50 / 3.00 / 4.50.',
    defaults: {
      fastPeriod: 9,
      slowPeriod: 15,
      swingLeft: 2,
      swingRight: 2,
      confirmPullbackMaxPoints: 0.5,
      stopLossPoints: 1,
      takeProfitPoints: 1.5,
      takeProfit2Points: 3,
      takeProfit3Points: 4.5,
      trailBufferPoints: 0,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'XAUUSD_MRPC_SCALP',
    name: 'XAUUSD MRPC Scalp',
    description:
      'Live MetaRPC multi-timeframe SMC scalping (D1→M1): HTF trend, structure, liquidity sweep, FVG, M5 confirm. The exit is the one you choose (TP1, TP2, TP3 or trailing SL). Growth mode in auto trade adds trades that the backtest does not have. Optional analysis API: POST /mrpc-scalp-analysis/analyze.',
    defaults: {
      swingLeft: 3,
      swingRight: 3,
      displacementMultiplier: 1.5,
      minFvgTicks: 2,
      tickSize: 0.01,
      slBufferTicks: 5,
      obToleranceTicks: 30,
      maxSpreadTicks: 80,
      rewardMultiple: 2,
      minRewardMultiple: 2,
      stopLossPoints: 5,
      takeProfitPoints: 10,
      takeProfit2Points: 15,
      takeProfit3Points: 20,
      trailBufferPoints: 2,
      trailSlAfterTarget: 1,
    },
  },
  {
    id: 'XAUUSD_MRPC_SWING',
    name: 'XAUUSD MRPC Swing (H1)',
    description:
      'Swing sibling of MRPC Scalp: D1/H4/H1 SMC. H1 entry. Structural SL capped at 10 pts (catalog stopLossPoints); TPs from 2.5R ladder. Chart & backtest on H1.',
    defaults: {
      swingLeft: 5,
      swingRight: 5,
      displacementMultiplier: 1.5,
      minFvgTicks: 2,
      tickSize: 0.01,
      slBufferTicks: 8,
      obToleranceTicks: 30,
      maxSpreadTicks: 80,
      rewardMultiple: 2.5,
      minRewardMultiple: 2,
      stopLossPoints: 10,
      takeProfitPoints: 25,
      takeProfit2Points: 40,
      takeProfit3Points: 60,
      trailBufferPoints: 3,
      trailSlAfterTarget: 2,
    },
  },
  {
    id: 'XAUUSD_MRPC_SWING_H4',
    name: 'XAUUSD MRPC Swing (H4)',
    description:
      'Same MRPC swing logic with H4 entry: D1/H4/H1 structure, H4 momentum. SL cap 10 pts; 2.5R TP ladder. Chart & backtest on H4.',
    defaults: {
      swingLeft: 5,
      swingRight: 5,
      displacementMultiplier: 1.5,
      minFvgTicks: 2,
      tickSize: 0.01,
      slBufferTicks: 8,
      obToleranceTicks: 30,
      maxSpreadTicks: 80,
      rewardMultiple: 2.5,
      minRewardMultiple: 2,
      stopLossPoints: 10,
      takeProfitPoints: 25,
      takeProfit2Points: 40,
      takeProfit3Points: 60,
      trailBufferPoints: 3,
      trailSlAfterTarget: 2,
    },
  },
  {
    id: 'FVG_IFVG',
    name: 'FVG + IFVG',
    description:
      'XAUUSD · M15. Three entries from a fair value gap (FVG), on closed candles, each can be switched on or off (Breakaway is off by default). Pullback: price comes back into the FVG and a candle closes beyond its 50% in the FVG direction. Breakaway: the FVG broke the last swing and 3 candles stay out of it; entry when those 3 candles break. IFVG: a candle closes through the FVG, then the retest from the other side is taken. SL is beyond the zone (breakaway: beyond the 3 candles), at most 10 pts. TP1 / TP2 / TP3 = 1:1 / 1:2 / 1:3; the whole trade closes at TP2. One trade at a time.',
    defaults: {
      enablePullback: 1,
      enableBreakaway: 0,
      enableIfvg: 1,
      minFvgPoints: 1,
      slBufferPoints: 0.5,
      pendingExpiryCandles: 30,
      stopLossPoints: 10,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
    },
  },
  {
    id: 'SMC_GOLD_PRO',
    name: 'SMC Gold Pro',
    description: 'XAUUSD on M15. H4 bias, H1 sweep and order block, M15 FVG close.',
    defaults: {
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
      stopLossPoints: 10,
      takeProfitPoints: 15,
      takeProfit2Points: 20,
      takeProfit3Points: 30,
      trailBufferPoints: 2,
      trailSlAfterTarget: 2,
    },
  },
];
export function getStrategyDefinition(id: string): StrategyDefinition | undefined {
  return STRATEGY_CATALOG.find((item) => item.id === id);
}

export function mergeStrategyParams(
  strategyId: string,
  input: Record<string, unknown> | undefined,
): Record<string, number> {
  const definition = getStrategyDefinition(strategyId);
  const defaults = definition?.defaults ?? {};
  const merged: Record<string, number> = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (typeof value === 'number') merged[key] = value;
  }
  for (const [key, value] of Object.entries(input ?? {})) {
    const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
    if (!Number.isFinite(numeric)) continue;
    if (
      strategyId === 'MTF_TREND_FOLLOWING'
      && (key === 'stopLossPoints' || key.startsWith('takeProfit'))
      && numeric <= 0
    ) {
      continue;
    }
    merged[key] = numeric;
  }
  // The strategy id alone picks sweep or breakout; a saved or typed value can never switch the logic.
  delete merged.pdSetupMode;
  if (strategyId === 'PDH_PDL_BREAKOUT_FVG') merged.pdSetupMode = 1;
  if (merged.trailPeakLockPct === undefined) merged.trailPeakLockPct = 50;
  return merged;
}

export function candlestickStrategyCatalog(): StrategyDefinition[] {
  return CANDLESTICK_STRATEGY_CATALOG.map((meta) => ({
    id: meta.id,
    name: `${meta.name} · Candlestick`,
    description: `${meta.direction} pattern engine — independent alerts, timeframe SL buffer, RR 1:2 or swing TP.`,
    defaults: { ...RISK_DEFAULT },
    engine: 'candlestick' as const,
  }));
}

export function isCandlestickCatalogStrategy(id: string): boolean {
  return isCandlestickStrategyId(id);
}

/** Classic strategies plus six candlestick engines (Chart, Backtest, Auto-trade pickers). */
export function mergedStrategyCatalog(): StrategyDefinition[] {
  return [...visibleStrategyCatalog(), ...candlestickStrategyCatalog()];
}
