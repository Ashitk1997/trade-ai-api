import { dateFormat } from './date-format.util';
import { buildTradeLevels, priceDigits } from './chart-trade-levels.util';
import { emaCrossBarSignal } from './ema-cross.strategy';
import { emaLadderReportGrossPoints, scanEma200Crosses, simulateEma200Ladder } from './ema-200-cross.strategy';
import { resolveTrailPeakLockPct, simulateHalfProfitTrail } from './half-profit-trail.util';
import { evaluateMomentumSignal } from './momentum.strategy';
import { rsiBarSignal } from './rsi-reversion.strategy';
import { sweepBacktestMode, scanLiquiditySweepSetups, sweepBarsForMode } from './liquidity-sweep.strategy';
import { barTimeToUtc, type BarTimeToUtc } from './bar-time.util';
import { MT5_TF, MT5_TF_SECONDS, mt5TimeframeLabel } from './mt5-timeframes';
import { scanSmcGold } from './smc/smc-gold.strategy';
import { isSmcGoldStrategy } from './smc/smc-strategy.util';
import { scanMsmSetups } from './msm-scalp.strategy';
import { scanSrrSetups } from './srr-scalp.strategy';
import { scanSidewaysBreakoutSetups, sidewaysLevelMode } from './sideways-breakout.strategy';
import { scanBreakoutRetestFibSetups } from './breakout-retest-fib.strategy';
import { scanPdFvgFibVpSetups } from './pd-fvg-fib-vp.strategy';
import { scanRangeTradingSetups } from './range-trading.strategy';
import { scanGoldScalpSweepSetups } from './gold-scalp-sweep.strategy';
import { scanGoldScalpingH1Setups, type GoldScalpH1BarSet } from './gold-scalping-h1.strategy';
import { scanGoldScalpingM5Setups, type GoldScalpM5BarSet } from './gold-scalping-m5.strategy';
import { scanGoldScalpingSetups, type GoldScalpBarSet, type ScalpFrames } from './gold-scalping.strategy';
import {
  scanMtfTrendFollowingSetups,
  simulateMtfTrendLadder,
  type MtfTrendBarSet,
} from './mtf-trend-following.strategy';
import {
  chartBarsForSmartSr,
  scanSmartSrBreakoutSetups,
  simulateSmartSrLadder,
} from './smart-sr-breakout.strategy';
import {
  scanXauusdMrpcScalpSetups,
  simulateXauusdMrpcScalpLadder,
  xauusdMrpcScalpSetupsToRaw,
} from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import {
  scanXauusdMrpcSwingSetups,
  simulateXauusdMrpcSwingLadder,
  xauusdMrpcSwingSetupsToRaw,
} from './xauusd-mrpc-swing/xauusd-mrpc-swing.strategy';
import { XauusdMrpcScalpBarSet } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';
import {
  isXauusdMrpcSwingStrategyId,
  mrpcSwingChartTimeframe,
  mrpcSwingDisplayBars,
  mrpcSwingEntryTf,
} from './xauusd-mrpc-family.util';
import { scanSilverBulletSetups } from './silver-bullet.strategy';
import { scanVolatilityBreakoutSetups } from './volatility-breakout.strategy';
import {
  scanXauusdSessionBreakoutSetups,
  sessionBreakoutLadderGrossPoints,
  simulateXauusdSessionBreakoutExit,
  type SessionBreakoutSimOutcome,
} from './xauusd-session-breakout.strategy';
import { SmcBarSet } from './smc/smc.types';
import { STRATEGY_CATALOG } from './strategy-catalog';
import { getPipSize } from '../candlestick-strategies/core/pip-calculation.util';
import { applyGlobalMaxStopLoss, capStopLossPointsDistance } from './stop-loss-cap.util';
import {
  istCalendarDate,
  istWeekdayShort,
  tradeOnSelectedDays,
} from './strategy-ist-calendar.util';
import {
  CHALLENGE_MAX_DAYS,
  CHALLENGE_SL_PIPS,
  challengeBlocksNewEntry,
  challengeDayIndexFromStart,
  challengeRowForIndex,
  challengeStartBalance,
  challengeStopLossFromEntry,
  challengeTargetBalance,
  challengeTierLabel,
  evaluateChallengeRuntime,
  istCalendarDayKey,
  resolveChallengeTier,
  type ChallengeCapitalTier,
} from '../auto-trade/gold-1000-challenge.util';
import { isPdFvgStrategyId, PriceBar, StrategyId, StrategyParams, usesPdDayBars } from './strategy.types';
import { PD_MID_SWEEP_ID, scanPdMidSweep } from './pd-mid-sweep.strategy';
import { closedFvgBars, FVG_IFVG_ID, scanFvg } from './fvg/fvg-ifvg.strategy';
import { GOLD_EMA_ID, scanGoldEma, type GoldEmaTrade } from './gold-ema.strategy';
import { closedIchimokuBars, roundIchimokuPrice } from './ichimoku-cloud.live';
import { ICHIMOKU_ID, scanIchimoku, type IchimokuTrade } from './ichimoku-cloud.strategy';
import { pointsToUsd } from './points-to-usd.util';
import { backtestExitRule } from './shared-exit';
import { type CandleSeries, REALISTIC_GOLD_SPREAD, isGold, realisticExit, realisticSummary, type RealisticSummary, seriesFor } from './realistic-exit';
import { simulateSlTrail, slTrailOn, slTrailPoints, type SlTrailTarget } from './sl-trail';
import { BacktestProfitProtection, simulateProfitProtection } from './profit-protection-backtest';

export { istCalendarDate, istWeekdayShort, tradeOnSelectedDays } from './strategy-ist-calendar.util';
export { isIstMarketWeekend } from './strategy-ist-calendar.util';

export type BacktestExitMode = 'TP1' | 'TP2' | 'TP3';
/** TP4: PDH/PDL sweep only (Fib TP1–TP4); other strategies score it as TP3. */
export type BacktestExitChoice = BacktestExitMode | 'TP4' | 'ALL' | 'LADDER';
export type BacktestExit = 'TARGET_1' | 'TARGET_2' | 'TARGET_3' | 'STOP_LOSS' | 'PROFIT_PROTECT' | 'LINE_EXIT' | 'BREAKEVEN' | 'OPEN';

export interface BacktestPreset {
  id: string;
  strategyId: StrategyId;
  name: string;
  description: string;
  timeframe: number;
  bothTimeframes: boolean;
  defaultExit: BacktestExitMode;
}

export const BACKTEST_PRESETS: BacktestPreset[] = [
  {
    id: 'EMA_200_M5',
    strategyId: 'EMA_200_CROSS',
    name: 'Gold EMA 20/50 cross — target EMA200 (5m)',
    description: 'Closed 5-minute candle: EMA 20 crossing above EMA 50 is a buy, crossing below is a sell. Stop is 10 points. TP1–TP3 split the distance from entry to EMA 200 into thirds (TP3 = EMA 200).',
    timeframe: 5,
    bothTimeframes: false,
    defaultExit: 'TP1',
  },
  {
    id: 'EMA_200_M15',
    strategyId: 'EMA_200_CROSS',
    name: 'Gold EMA 20/50 cross — target EMA200 (15m)',
    description: 'Same EMA 20/50 cross on the 15-minute chart. Stop is 10 points. TP1–TP3 split entry → EMA 200 into thirds.',
    timeframe: 15,
    bothTimeframes: false,
    defaultExit: 'TP1',
  },
  {
    id: 'EMA_200_BOTH',
    strategyId: 'EMA_200_CROSS',
    name: 'Gold EMA 20/50 cross — target EMA200 (5m + 15m)',
    description: 'Runs the EMA 20/50 cross on 5-minute and 15-minute candles. Stop is 10 points. TP1–TP3 split entry → EMA 200 into thirds.',
    timeframe: 5,
    bothTimeframes: true,
    defaultExit: 'TP1',
  },
  {
    id: 'SMC_GOLD_M15',
    strategyId: 'SMC_GOLD_PRO',
    name: 'SMC Gold Pro (15m)',
    description: 'M15 SMC Gold setups. Stop is 10 points, TP1 is 15 points, TP2 is 20 points, and TP3 is 3R.',
    timeframe: 15,
    bothTimeframes: false,
    defaultExit: 'TP2',
  },
  {
    id: 'SMC_CHALLENGE_M15',
    strategyId: 'SMC_GOLD_CHALLENGE',
    name: 'SMC Gold Challenge (15m)',
    description:
      'SMC challenge backtest: capital tier $100→$1000 / $500→$5000 / $1000→$10000. From date = IST day 1. 10.00 price (100-pip) SL, daily cap & plan lots.',
    timeframe: 15,
    bothTimeframes: false,
    defaultExit: 'TP2',
  },
  {
    id: 'RANGE_TRADING_M5',
    strategyId: 'RANGE_TRADING',
    name: 'Range Trading XAUUSD (M5)',
    description: '40-bar S/R range, touch+rejection entries, opposite boundary targets, breakout invalidation.',
    timeframe: 5,
    bothTimeframes: false,
    defaultExit: 'TP1',
  },
  {
    id: 'EMA_CROSS_M5',
    strategyId: 'EMA_CROSS',
    name: 'EMA Cross (5m)',
    description: 'Fast EMA crossing the slow EMA on the 5-minute chart, using the strategy stop and targets.',
    timeframe: 5,
    bothTimeframes: false,
    defaultExit: 'TP1',
  },
  {
    id: 'RSI_M5',
    strategyId: 'RSI_REVERSION',
    name: 'RSI Reversion (5m)',
    description: 'RSI oversold buys and overbought sells on the 5-minute chart, using the strategy stop and targets.',
    timeframe: 5,
    bothTimeframes: false,
    defaultExit: 'TP1',
  },
  {
    id: 'LIQUIDITY_SWEEP_M15',
    strategyId: 'LIQUIDITY_SWEEP',
    name: 'Liquidity sweep (M15)',
    description:
      'M15 swing liquidity sweep only. SL beyond the wick. Strategy TP1 10 pts, TP2 15 pts (TP3 is 3R in the report).',
    timeframe: 15,
    bothTimeframes: false,
    defaultExit: 'TP2',
  },
  {
    id: 'LIQUIDITY_SWEEP_H1',
    strategyId: 'LIQUIDITY_SWEEP',
    name: 'Liquidity sweep (H1)',
    description:
      'H1 swing liquidity sweep only. SL beyond the wick. Strategy TP1 22 pts, TP2 40 pts (TP3 is 3R in the report).',
    timeframe: 16385,
    bothTimeframes: false,
    defaultExit: 'TP2',
  },
  {
    id: 'AI_MOMENTUM_M5',
    strategyId: 'AI_MOMENTUM',
    name: 'AI Momentum (5m)',
    description:
      'Price breaks above or below the opening reference band by the configured percentage. Uses catalog defaults: stop 5 points, TP1 10, TP2 20 (targets scale with risk).',
    timeframe: 5,
    bothTimeframes: false,
    defaultExit: 'TP1',
  },
];

export function getBacktestPreset(id: string): BacktestPreset | undefined {
  return BACKTEST_PRESETS.find((item) => item.id === id);
}

const BACKTEST_DEFAULT_EXIT: Partial<Record<StrategyId, BacktestExitMode>> = {
  LIQUIDITY_SWEEP: 'TP2',
  SMC_GOLD_PRO: 'TP2',
  SMC_GOLD_CHALLENGE: 'TP2',
  PDH_PDL_FVG_FIB: 'TP2',
  PDH_PDL_BREAKOUT_FVG: 'TP2',
  // Auto trade closes the whole trade at TP2.
  FVG_IFVG: 'TP2',
};

/** Build a virtual preset from catalog (strategy + timeframe chosen in the UI). */
export function resolveBacktestRunPreset(strategyId: StrategyId): BacktestPreset {
  const entry = STRATEGY_CATALOG.find((item) => item.id === strategyId);
  if (!entry) {
    throw new Error(`Unknown strategy: ${strategyId}`);
  }
  return {
    id: strategyId,
    strategyId,
    name: entry.name,
    description: strategyId === 'SMC_GOLD_CHALLENGE'
      ? entry.description.replace('100-pip SL', '10.00 price (100-pip) SL')
      : entry.description,
    timeframe: isSmcGoldStrategy(strategyId)
      ? 15
      : strategyId === 'BREAKOUT_RETEST_FIB' || usesPdDayBars(strategyId) || strategyId === 'SMART_SR_BREAKOUT' || strategyId === ICHIMOKU_ID || strategyId === GOLD_EMA_ID || strategyId === FVG_IFVG_ID
        ? 15
        : strategyId === 'MSM_SCALP'
          ? 1
          : strategyId === 'GOLD_SCALP' || strategyId === 'GOLD_SCALP_2H4' || strategyId === 'GOLD_SCALP_SWEEP'
            ? 16388
            : strategyId === 'GOLD_SCALP_H1'
              ? 16385
              : strategyId === 'XAUUSD_MRPC_SCALP'
                ? 5
                : strategyId === 'XAUUSD_SESSION_BREAKOUT'
                  ? 15
                  : isXauusdMrpcSwingStrategyId(strategyId)
                    ? mrpcSwingChartTimeframe(strategyId)
                    : 5,
    bothTimeframes: false,
    defaultExit: BACKTEST_DEFAULT_EXIT[strategyId] ?? 'TP1',
  };
}

/** The backtest runs any strategy on the chosen timeframe; without one, on the strategy's own. */
export function applyBacktestRunOptions(
  preset: BacktestPreset,
  options: { timeframe?: number; bothTimeframes?: boolean },
): BacktestPreset {
  if (options.bothTimeframes && preset.strategyId === 'EMA_200_CROSS') {
    return { ...preset, bothTimeframes: true, timeframe: 5 };
  }
  if (options.timeframe != null) {
    return { ...preset, timeframe: options.timeframe, bothTimeframes: false };
  }
  return preset;
}

/** Gold Scalp reads its SL from the frame below the signal candle: H4 → H1, H1 → M15 and M5 → M1, as it does live. */
export function scalpStopTimeframe(timeframe: number): number {
  const period = barPeriodSeconds(timeframe);
  if (period > 14_400) return MT5_TF.H4;
  if (period > 3_600) return MT5_TF.H1;
  if (period > 900) return 15;
  return period > 300 ? 5 : 1;
}

export function backtestTimeframeLabel(timeframe: number): string {
  if (timeframe === 1) return 'M1';
  if (timeframe === 5) return 'M5';
  if (timeframe === 15) return 'M15';
  if (timeframe === 30) return 'M30';
  return mt5TimeframeLabel(timeframe) ?? `TF${timeframe}`;
}

function emaScanSlot(timeframe: number): 'M5' | 'M15' {
  return timeframe === 5 ? 'M5' : 'M15';
}

export interface StrategyTradeSetup {
  /** Why the strategy enters, for the auto trade log and alerts. */
  reason?: string;
  time: number;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  /** SL before the global limit: the scans end their pause with this one. */
  scanStopLoss?: number;
  /** Optional fourth target (PDH/PDL sweep Fib TP4). */
  tp4?: number;
  timeframe: string;
  bars: PriceBar[];
  entryAtBarOpen?: boolean;
  trailExit?: { exit: BacktestExit; exitPrice: number };
  /** Exit already decided by the strategy's own engine (limit fill, SL/TP); never re-simulated. */
  engineExit?: {
    exit: BacktestExit;
    exitPrice: number;
    exitTime: number;
    /** TP1–TP4 touched before the exit (engine-tracked). */
    targetsHit?: boolean[];
    /** Best price reached before the exit and its distance from entry. */
    maxFavorablePrice?: number;
    maxFavorablePoints?: number;
    /** Points of the whole trade when part of it closed earlier (PDH/PDL 50% Sweep: half at TP1). */
    grossPoints?: number;
    /** SL trail: points of the half closed at the step and of the rest; the lot size decides how they add up. */
    parts?: { step: number; rest: number };
  };
}

function engineOutcome(setup: RawSetup) {
  const engine = setup.engineExit!;
  const touched = engine.targetsHit ?? [false, false, false];
  if (engine.exit === 'BREAKEVEN') {
    return { exit: engine.exit, exitPrice: engine.exitPrice, exitTime: engine.exitTime, tp1Hit: touched[0], tp2Hit: touched[1], tp3Hit: touched[2] };
  }
  // "Hit" = closed in profit through that target; targets only touched before a stop are reported separately.
  const closedAtTarget = engine.exit === 'LINE_EXIT' || engine.exit === 'TARGET_1' || engine.exit === 'TARGET_2' || engine.exit === 'TARGET_3';
  const hits = closedAtTarget
    ? engine.targetsHit ?? [true, engine.exit !== 'TARGET_1', engine.exit === 'TARGET_3']
    : [false, false, false];
  return {
    exit: engine.exit,
    exitPrice: engine.exitPrice,
    exitTime: engine.exitTime,
    tp1Hit: hits[0],
    tp2Hit: hits[1],
    tp3Hit: hits[2],
  };
}

type RawSetup = StrategyTradeSetup;

function finalizeSetups(symbol: string, setups: RawSetup[], params: StrategyParams = {}): RawSetup[] {
  const maxSlPts = capStopLossPointsDistance(params.stopLossPoints ?? 10);
  return setups.map((setup) => ({
    ...setup,
    scanStopLoss: setup.stopLoss,
    stopLoss: applyGlobalMaxStopLoss(symbol, setup.side, setup.entry, setup.stopLoss, maxSlPts),
  }));
}

export function strategyUsesLadderExits(strategyId: StrategyId): boolean {
  return strategyId === 'EMA_200_CROSS'
    || strategyId === 'MTF_TREND_FOLLOWING'
    || strategyId === 'SMART_SR_BREAKOUT'
    || strategyId === 'XAUUSD_MRPC_SCALP'
    || isXauusdMrpcSwingStrategyId(strategyId);
}

function runLadderSimulation(
  strategyId: StrategyId,
  setup: RawSetup,
  symbol = 'XAUUSD',
  params: StrategyParams = { trailBufferPoints: 2, trailSlAfterTarget: 2 },
) {
  const peakLockPct = resolveTrailPeakLockPct(params);
  if (strategyId === 'MTF_TREND_FOLLOWING') {
    return simulateMtfTrendLadder(
      {
        side: setup.side,
        entryTime: setup.time,
        entryPrice: setup.entry,
        stopLoss: setup.stopLoss,
        takeProfit1: setup.tp1,
        takeProfit2: setup.tp2,
        takeProfit3: setup.tp3,
      },
      setup.bars,
      symbol,
      { peakLockPct },
    );
  }
  if (strategyId === 'XAUUSD_MRPC_SCALP' || isXauusdMrpcSwingStrategyId(strategyId)) {
    const ladderInput = {
      side: setup.side,
      signalTime: setup.time,
      entryTime: setup.time,
      entryPrice: setup.entry,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.tp1,
      takeProfit2: setup.tp2,
      takeProfit3: setup.tp3,
      confidence: 0,
      riskReward: 2,
      marketTrend: '',
      marketStructure: '',
      liquidity: '',
      fvg: '',
      reasons: [],
      warnings: [],
      setupKey: `bt:${setup.time}`,
    };
    const ladder = isXauusdMrpcSwingStrategyId(strategyId)
      ? simulateXauusdMrpcSwingLadder(ladderInput, setup.bars, symbol)
      : simulateXauusdMrpcScalpLadder(ladderInput, setup.bars, symbol);
    const exit: BacktestExit = ladder.slHit
      ? 'STOP_LOSS'
      : ladder.tp3Hit
        ? 'TARGET_3'
        : ladder.tp2Hit
          ? 'TARGET_2'
          : ladder.tp1Hit
            ? 'TARGET_1'
            : 'OPEN';
    return {
      exit,
      exitPrice: ladder.exitPrice,
      exitTime: ladder.exitTime,
      tp1Hit: ladder.tp1Hit,
      tp2Hit: ladder.tp2Hit,
      tp3Hit: ladder.tp3Hit,
    };
  }
  if (strategyId === 'XAUUSD_SESSION_BREAKOUT') {
    const row = simulateXauusdSessionBreakoutExit(
      {
        side: setup.side,
        entry: setup.entry,
        stopLoss: setup.stopLoss,
        tp1: setup.tp1,
        tp2: setup.tp2,
        tp3: setup.tp3,
        time: setup.time,
      },
      setup.bars,
      'LADDER',
    );
    return {
      exit: row.exit as BacktestExit,
      exitPrice: row.exitPrice,
      exitTime: row.exitTime,
      tp1Hit: row.tp1Hit,
      tp2Hit: row.tp2Hit,
      tp3Hit: row.tp3Hit,
    };
  }
  if (strategyId === 'SMART_SR_BREAKOUT') {
    return simulateSmartSrLadder(
      {
        side: setup.side,
        entryTime: setup.time,
        entryPrice: setup.entry,
        stopLoss: setup.stopLoss,
        takeProfit1: setup.tp1,
        takeProfit2: setup.tp2,
        takeProfit3: setup.tp3,
      },
      setup.bars,
      { peakLockPct },
    );
  }
  return simulateLadderTargets(setup, symbol, params);
}

export function simulateTradeExit(
  strategyId: StrategyId,
  setup: RawSetup,
  exitMode: BacktestExitMode | 'LADDER',
  params: StrategyParams = {},
): {
  exit: BacktestExit;
  exitPrice: number;
  exitTime: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
} {
  if (setup.engineExit) return engineOutcome(setup);
  if (strategyUsesLadderExits(strategyId) || exitMode === 'LADDER') {
    return runLadderSimulation(strategyId, setup, 'XAUUSD', params);
  }
  return simulate(setup, exitMode, resolveTrailPeakLockPct(params));
}

export function simulateTradesFromSetups(
  strategyId: StrategyId,
  setups: RawSetup[],
  exitMode: BacktestExitMode | 'LADDER',
  params: StrategyParams = {},
  protection?: { settings: BacktestProfitProtection; lots: number },
): import('./strategy.types').BacktestTrade[] {
  return setups.flatMap((setup) => {
    const simulatedProtection = protection
      ? simulateProfitProtection(setup, protection.lots, protection.settings)
      : undefined;
    const outcome = simulatedProtection ?? simulateTradeExit(strategyId, setup, exitMode, params);
    if (simulatedProtection?.exit === 'OPEN') return [];
    const points = simulatedProtection ? simulatedProtection.grossPoints : strategyUsesLadderExits(strategyId)
      ? emaLadderReportGrossPoints(
          {
            side: setup.side,
            entryPrice: setup.entry,
            takeProfit1: setup.tp1,
            takeProfit2: setup.tp2,
            takeProfit3: setup.tp3,
          },
          outcome,
        )
      : setup.side === 'BUY'
        ? outcome.exitPrice - setup.entry
        : setup.entry - outcome.exitPrice;
    return [{
      side: setup.side,
      entryTime: setup.time,
      entryPrice: setup.entry,
      exitTime: outcome.exitTime,
      exitPrice: outcome.exitPrice,
      points,
    }];
  });
}

export interface BacktestTargetResult {
  label: string;
  price: number;
  result: 'HIT' | 'STOP_LOSS' | 'OPEN';
  points: number;
}

export interface BacktestTradeRow {
  time: number;
  timeIst: string;
  timeGold: string;
  timeframe: string;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4?: number;
  targets: BacktestTargetResult[];
  exit: BacktestExit;
  exitPrice: number;
  stopGap?: boolean;
  grossPoints: number;
  netPoints: number;
  pnlUsd: number;
  pnlInr: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  /** Best price reached before the exit (strategies with an engine exit, e.g. PDH/PDL sweep). */
  maxFavorablePrice?: number;
  maxFavorablePoints?: number;
  /** How many of TP1–TP3 price touched before the exit (also when the trade was stopped). */
  targetsTouched?: number;
  challengeDay?: number;
  challengeLots?: number;
  /** The same entry with the end worked out again on smaller candles, after the spread (realistic-exit.ts). */
  realistic?: { exit: string; exitPrice: number; netPoints: number; pnlUsd: number; pnlInr: number };
}

export interface BacktestChallengeDayRow {
  dayIndex: number;
  dateIst: string;
  dailyProfitTargetUsd: number;
  planBalanceTargetUsd: number;
  lotSize: number;
  trades: number;
  realizedUsd: number;
  metDailyTarget: boolean;
}

export interface BacktestChallengePlanSummary {
  tier: ChallengeCapitalTier;
  tierLabel: string;
  startDateIst: string;
  startBalanceUsd: number;
  targetBalanceUsd: number;
  endPlanBalanceUsd: number;
  netPlanPnlUsd: number;
  targetReached: boolean;
  tradesTaken: number;
  maxTradesPerDay: number;
  stopLossPips: number;
  dailyBreakdown: BacktestChallengeDayRow[];
  note: string;
}

export interface BacktestReport {
  presetId: string;
  strategyName: string;
  description: string;
  symbol: string;
  fromDate: string;
  toDate: string;
  lots: number;
  usdInr: number;
  rateSource: 'live' | 'manual';
  spread: number;
  slippage: number;
  exitMode: BacktestExitChoice;
  profitProtection?: BacktestProfitProtection;
  tradingDays: 'ALL' | 'MON_WED';
  /** TP1 / TP2 / TP3 hypothetical exits plus ALL (ladder) when exit mode is ALL. */
  exitResults?: Array<{
    exitMode: BacktestExitMode | 'TP4' | 'ALL';
    summary: BacktestReport['summary'];
    trades: BacktestTradeRow[];
  }>;
  challengePlan?: BacktestChallengePlanSummary;
  historyNote: string;
  dataHealth: {
    status: 'ok' | 'empty';
    provider: string;
    lastSuccess: string;
    lastClosedCandle: string;
    stale: boolean;
    bars: number;
  };
  summary: {
    signals: number;
    wins: number;
    losses: number;
    breakeven: number;
    winRate: number;
    profitFactor: number | null;
    grossPoints: number;
    netPoints: number;
    winPoints: number;
    lossPoints: number;
    pnlUsd: number;
    pnlInr: number;
    maxDrawdownUsd: number;
    maxDrawdownInr: number;
    tp1Hits: number;
    tp2Hits: number;
    tp3Hits: number;
    /** Trades where at least one of TP1/TP2/TP3 was touched (ladder). */
    tpHitsAny: number;
    slHits: number;
    targetLabels: string[];
    targetHits: number[];
    /** Missing with profit protection, and for a strategy whose exit cannot be checked. */
    realistic?: RealisticSummary;
  };
  /** What the realistic result is and which candles it used. */
  realisticNote?: string;
  /** The broker has no candles for part of the chosen dates. */
  dataWarning?: string;
  trades: BacktestTradeRow[];
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clockParts(unixSec: number, timeZone: string) {
  const parts = dateFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(new Date(unixSec * 1000));
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    day: pick('day'),
    month: pick('month'),
    year: pick('year'),
    hour: pick('hour'),
    minute: pick('minute'),
    period: pick('dayPeriod').toUpperCase(),
  };
}

/** India (IST) — broker signal time for local journal. */
export function formatIst(unixSec: number): string {
  const { day, month, year, hour, minute, period } = clockParts(unixSec, 'Asia/Kolkata');
  return `${year}-${month}-${day} ${hour}:${minute} ${period}`;
}

const BACKTEST_WARMUP_BARS = 600;
const BACKTEST_MAX_BARS = 20_000;
/** Match chart history depth so EMA 20/50/200 values align with the Chart screen. */
export const EMA_200_BACKTEST_HISTORY_BARS = 1500;

/** Seconds per candle for MT minute codes and MT5 hour/day/week/month enums. */
export function barPeriodSeconds(timeframe: number): number {
  if (MT5_TF_SECONDS[timeframe]) return MT5_TF_SECONDS[timeframe];
  if (timeframe >= 1 && timeframe <= 4_320) return timeframe * 60;
  return 300;
}

/** MetaRPC window for a backtest range (warmup bars before from, end at to). */
export function backtestPriceHistoryQuery(
  fromSec: number,
  toSec: number,
  timeframe: number,
  warmupBars = BACKTEST_WARMUP_BARS,
  minHistoryBars?: number,
): { maxBars: number; fromTime: number; toTime: number } {
  const period = barPeriodSeconds(timeframe);
  const warmupFrom = Math.max(0, fromSec - warmupBars * period);
  const depthFrom = minHistoryBars ? Math.max(0, toSec - minHistoryBars * period) : warmupFrom;
  const fromTime = Math.min(warmupFrom, depthFrom);
  const spanSec = Math.max(period, toSec - fromTime);
  let maxBars = Math.min(BACKTEST_MAX_BARS, Math.ceil(spanSec / period) + 16);
  if (minHistoryBars) maxBars = Math.max(maxBars, minHistoryBars);
  return { maxBars, fromTime, toTime: toSec };
}

export function setupInBacktestRange(
  setupTime: number,
  fromSec: number,
  toSec: number,
  fromDate: string,
  toDate: string,
): boolean {
  if (setupTime < fromSec || setupTime > toSec) return false;
  const day = istCalendarDate(setupTime);
  return day >= fromDate && day <= toDate;
}

/** Gold spot reference clock (London OTC session). */
export function formatGoldTime(unixSec: number): string {
  const { hour, minute, period } = clockParts(unixSec, 'Europe/London');
  return `${hour}:${minute} ${period}`;
}

export function formatGoldDateTime(unixSec: number): string {
  const { day, month, year, hour, minute, period } = clockParts(unixSec, 'Europe/London');
  return `${year}-${month}-${day} ${hour}:${minute} ${period}`;
}

function stretchTargets(symbol: string, side: 'BUY' | 'SELL', entry: number, stopLoss: number, tp1: number, tp2?: number) {
  const risk = Math.abs(entry - stopLoss);
  const dir = side === 'BUY' ? 1 : -1;
  return {
    tp1: roundPx(symbol, tp1),
    tp2: roundPx(symbol, tp2 && tp2 !== tp1 ? tp2 : entry + dir * risk * 2),
    tp3: roundPx(symbol, entry + dir * risk * 3),
  };
}

function simulateLadderTargets(
  setup: RawSetup,
  symbol = 'XAUUSD',
  params: StrategyParams = { trailBufferPoints: 2, trailSlAfterTarget: 2 },
) {
  if (setup.engineExit) return engineOutcome(setup);
  if (setup.trailExit) {
    return {
      exit: setup.trailExit.exit,
      exitPrice: setup.trailExit.exitPrice,
      exitTime: setup.time,
      tp1Hit: false,
      tp2Hit: false,
      tp3Hit: false,
    };
  }
  const outcome = simulateEma200Ladder(
    {
      time: setup.time,
      side: setup.side,
      entryPrice: setup.entry,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.tp1,
      takeProfit2: setup.tp2,
      takeProfit3: setup.tp3,
    },
    setup.bars,
    {
      symbol,
      trailBufferPoints: params.trailBufferPoints ?? 2,
      trailSlAfterTarget: params.trailSlAfterTarget ?? 2,
      peakLockPct: resolveTrailPeakLockPct(params),
    },
  );
  return {
    exit: outcome.exit as BacktestExit,
    exitPrice: outcome.exitPrice,
    exitTime: outcome.exitTime,
    tp1Hit: outcome.tp1Hit,
    tp2Hit: outcome.tp2Hit,
    tp3Hit: outcome.tp3Hit,
  };
}

function targetFor(setup: RawSetup, mode: BacktestExitMode): { price: number; exit: 'TARGET_1' | 'TARGET_2' | 'TARGET_3' } {
  if (mode === 'TP3') return { price: setup.tp3, exit: 'TARGET_3' };
  if (mode === 'TP2') return { price: setup.tp2, exit: 'TARGET_2' };
  return { price: setup.tp1, exit: 'TARGET_1' };
}

function simulate(setup: RawSetup, mode: BacktestExitMode, peakLockPct = 50) {
  if (setup.engineExit) return engineOutcome(setup);
  if (setup.trailExit && mode === 'TP1') {
    return {
      exit: setup.trailExit.exit,
      exitPrice: setup.trailExit.exitPrice,
      exitTime: setup.time,
      tp1Hit: false,
      tp2Hit: false,
      tp3Hit: false,
    };
  }
  const chosen = targetFor(setup, mode);
  const outcome = simulateHalfProfitTrail(
    {
      side: setup.side,
      entryPrice: setup.entry,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.tp1,
      takeProfit2: setup.tp2,
      takeProfit3: setup.tp3,
      time: setup.time,
    },
    setup.bars,
    {
      takeProfitExit: { price: chosen.price, exit: chosen.exit },
      peakLockPct,
      fromEntryBarInclusive: setup.entryAtBarOpen === false,
    },
  );
  return {
    exit: outcome.exit as BacktestExit,
    exitPrice: outcome.exitPrice,
    exitTime: outcome.exitTime,
    tp1Hit: outcome.tp1Hit,
    tp2Hit: outcome.tp2Hit,
    tp3Hit: outcome.tp3Hit,
  };
}

function targetSpecs(setup: RawSetup): Array<{ label: string; price: number; mode: BacktestExitMode }> {
  return [
    { label: 'TP1', price: setup.tp1, mode: 'TP1' },
    { label: 'TP2', price: setup.tp2, mode: 'TP2' },
    { label: 'TP3', price: setup.tp3, mode: 'TP3' },
  ];
}

function targetResult(
  setup: RawSetup,
  spec: { label: string; price: number; mode: BacktestExitMode },
  peakLockPct = 50,
): BacktestTargetResult {
  const outcome = simulate(setup, spec.mode, peakLockPct);
  const points = round2(setup.side === 'BUY' ? outcome.exitPrice - setup.entry : setup.entry - outcome.exitPrice);
  const result = outcome.exit === 'STOP_LOSS' ? 'STOP_LOSS' : outcome.exit === 'OPEN' ? 'OPEN' : 'HIT';
  return { label: spec.label, price: spec.price, result, points };
}

function emaSetups(
  bars: PriceBar[],
  params: StrategyParams,
  symbol: string,
  chartTimeframe: number,
  rangeFromSec?: number,
): RawSetup[] {
  const label = backtestTimeframeLabel(chartTimeframe);
  return scanEma200Crosses(bars, params, symbol, emaScanSlot(chartTimeframe), rangeFromSec).map((setup) => ({
    time: setup.time,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe: label,
    bars,
  }));
}

function sweepSetups(
  sweepBars: import('./liquidity-sweep.strategy').SweepBarSet,
  params: StrategyParams,
  symbol: string,
  chartTimeframe: number,
  chartBars: PriceBar[],
): RawSetup[] {
  const mode = sweepBacktestMode(chartTimeframe);
  const label = backtestTimeframeLabel(chartTimeframe);
  const bars = label === mode ? sweepBarsForMode(sweepBars, mode) : chartBars;
  return scanLiquiditySweepSetups(sweepBars, params, symbol, mode, { bars, periodSec: barPeriodSeconds(chartTimeframe) }).map((signal) => {
    const targets = stretchTargets(symbol, signal.side, signal.entryPrice, signal.stopLoss, signal.takeProfit1, signal.takeProfit2);
    return {
      reason: signal.reason,
      time: signal.time,
      side: signal.side,
      entry: signal.entryPrice,
      stopLoss: signal.stopLoss,
      ...targets,
      timeframe: label,
      bars,
    };
  });
}

function msmSetups(bars: PriceBar[], params: StrategyParams, symbol: string, timeframe: string): RawSetup[] {
  return scanMsmSetups(bars, params, symbol).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars,
    entryAtBarOpen: true,
  }));
}

function silverBulletSetups(bars: PriceBar[], params: StrategyParams, symbol: string, timeframe: string): RawSetup[] {
  return scanSilverBulletSetups(bars, params, symbol).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars,
  }));
}

function xauusdSessionBreakoutSetups(
  bars: PriceBar[],
  params: StrategyParams,
  symbol: string,
  timeframe: string,
): RawSetup[] {
  return scanXauusdSessionBreakoutSetups(bars, params, symbol).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars,
  }));
}

function volatilitySetups(
  bars: PriceBar[],
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  maxStopLossPoints?: number,
): RawSetup[] {
  return scanVolatilityBreakoutSetups(bars, params, symbol, maxStopLossPoints).map((setup) => {
    const points = setup.side === 'BUY' ? setup.trailExitPrice - setup.entryPrice : setup.entryPrice - setup.trailExitPrice;
    return {
      reason: setup.reason,
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      tp1: setup.takeProfit1,
      tp2: setup.takeProfit2,
      tp3: setup.takeProfit3,
      timeframe,
      bars,
      trailExit: {
        exit: points >= 0 ? 'TARGET_1' : 'STOP_LOSS',
        exitPrice: setup.trailExitPrice,
      },
    };
  });
}

function rangeTradingSetups(bars: PriceBar[], params: StrategyParams, symbol: string, timeframe: string): RawSetup[] {
  return scanRangeTradingSetups(bars, params, symbol, 0.35).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars,
    entryAtBarOpen: true,
  }));
}

function breakoutRetestFibSetups(
  bars: PriceBar[],
  params: StrategyParams,
  symbol: string,
  timeframe: string,
): RawSetup[] {
  return scanBreakoutRetestFibSetups(bars, params, symbol).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars,
    entryAtBarOpen: true,
  }));
}

function pdFvgFibVpSetups(
  bars: PriceBar[],
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  d1Bars?: PriceBar[],
  maxStopLossPoints?: number,
  periodSec?: number,
): RawSetup[] {
  const last = bars.at(-1);
  return scanPdFvgFibVpSetups(bars, params, symbol, d1Bars, { maxStopLossPoints, periodSec }).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfits[0],
    tp2: setup.takeProfits[1],
    tp3: setup.takeProfits[2],
    ...(setup.takeProfits[3] !== undefined ? { tp4: setup.takeProfits[3] } : {}),
    timeframe,
    bars,
    entryAtBarOpen: false,
    engineExit: {
      ...(setup.exit === 'OPEN'
        ? { exit: 'OPEN' as const, exitPrice: last?.close ?? setup.entryPrice, exitTime: last?.time ?? setup.entryTime }
        : {
          exit: setup.exit === 'TP' ? (`TARGET_${Math.min(setup.exitTarget, 3)}` as BacktestExit) : setup.parts ? 'BREAKEVEN' as const : 'STOP_LOSS' as const,
          exitPrice: setup.exitPrice ?? setup.entryPrice,
          exitTime: setup.exitTime ?? setup.entryTime,
        }),
      targetsHit: setup.targetsHit,
      ...(setup.parts ? { parts: setup.parts } : {}),
      maxFavorablePrice: setup.maxFavorablePrice,
      maxFavorablePoints: setup.maxFavorablePoints,
    },
  }));
}

/** PDH/PDL 50% Sweep: the strategy's own exits (half at TP1, the rest at TP2 or the entry). */
function pdMidSweepSetups(bars: PriceBar[], params: StrategyParams, symbol: string, timeframe: string, d1Bars?: PriceBar[], periodSec?: number): RawSetup[] {
  return scanPdMidSweep(bars, params, symbol, d1Bars ?? [], { periodSec }).trades.map((trade) => ({
    time: trade.time,
    side: trade.side,
    entry: trade.entry,
    stopLoss: trade.stopLoss,
    tp1: trade.tp1,
    tp2: trade.tp2,
    tp3: trade.tp2,
    timeframe,
    bars,
    entryAtBarOpen: false,
    engineExit: {
      exit: trade.exit === 'STOP_LOSS' ? 'STOP_LOSS' : trade.exit === 'BREAKEVEN' ? 'TARGET_1' : trade.exit === 'TARGET_2' ? 'TARGET_2' : 'OPEN',
      exitPrice: trade.exitPrice,
      exitTime: trade.exitTime,
      targetsHit: [trade.tp1Hit, trade.exit === 'TARGET_2', false],
      maxFavorablePrice: trade.maxFavorablePrice,
      maxFavorablePoints: trade.maxFavorablePoints,
      grossPoints: trade.points,
    },
  }));
}

/** FVG + IFVG: the whole trade closes at `exitTarget` (TP2 unless another TP is chosen) or at the SL. */
function fvgSetups(bars: PriceBar[], params: StrategyParams, symbol: string, timeframe: string): RawSetup[] {
  return scanFvg(closedFvgBars(bars), params, symbol).trades.map((trade) => ({
    time: trade.time,
    side: trade.side,
    entry: trade.entry,
    stopLoss: trade.stopLoss,
    tp1: trade.tp1,
    tp2: trade.tp2,
    tp3: trade.tp3,
    timeframe,
    bars,
    entryAtBarOpen: false,
    engineExit: {
      exit: trade.exit === 'TARGET' ? (`TARGET_${trade.targetsHit.filter(Boolean).length}` as BacktestExit) : trade.exit,
      exitPrice: trade.exitPrice,
      exitTime: trade.exitTime,
      targetsHit: trade.targetsHit,
      maxFavorablePrice: trade.maxFavorablePrice,
      maxFavorablePoints: trade.maxFavorablePoints,
      grossPoints: trade.points,
      ...(trade.parts ? { parts: trade.parts } : {}),
    },
  }));
}

/**
 * Ichimoku Cloud and Gold 40/75 EMA: the strategy's own exits. It has no fixed target, so TP1 / TP2 / TP3 all are the price where
 * the trade ended; "hit" means that was in profit.
 */
function crossSetups(trades: Array<IchimokuTrade | GoldEmaTrade>, closed: PriceBar[], symbol: string, timeframe: string): RawSetup[] {
  const px = (value: number) => roundIchimokuPrice(symbol, value);
  return trades.map((trade) => {
    const end = px(trade.exitPrice);
    const won = !trade.open && trade.points > 0;
    return {
      time: trade.time,
      side: trade.side,
      entry: px(trade.entry),
      stopLoss: px(trade.stopLoss),
      tp1: end,
      tp2: end,
      tp3: end,
      timeframe,
      bars: closed,
      entryAtBarOpen: false,
      engineExit: {
        exit: trade.open ? 'OPEN' : trade.exitReason === 'STOP_LOSS' ? 'STOP_LOSS' : trade.exitReason === 'BREAK_EVEN' ? 'BREAKEVEN' : 'LINE_EXIT',
        exitPrice: trade.exitPrice,
        exitTime: trade.exitTime,
        targetsHit: [won, won, won],
        maxFavorablePrice: trade.maxFavorablePrice,
        maxFavorablePoints: px(trade.maxFavorablePoints),
        ...(trade.parts ? { parts: trade.parts } : {}),
      },
    };
  });
}

function sidewaysSetups(
  bars: PriceBar[],
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  mode: 'fixed' | 'zone' | 'atr' = 'fixed',
): RawSetup[] {
  return scanSidewaysBreakoutSetups(bars, params, symbol, mode).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars,
    entryAtBarOpen: setup.fill === 'next-open',
  }));
}

function mtfTrendSetups(
  bars: MtfTrendBarSet,
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  rangeFromSec?: number,
  signalSec?: number,
): RawSetup[] {
  return scanMtfTrendFollowingSetups(bars, params, symbol, rangeFromSec, signalSec).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars: bars.m5,
    entryAtBarOpen: true,
  }));
}

function smartSrSetups(
  bars: MtfTrendBarSet,
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  chartTf: number,
  chartBars: PriceBar[],
  rangeFromSec?: number,
): RawSetup[] {
  return scanSmartSrBreakoutSetups(bars, params, symbol, chartTf, rangeFromSec, { bars: chartBars, periodSec: barPeriodSeconds(chartTf) }).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars: chartBars,
  }));
}

function goldScalpSetups(
  bars: GoldScalpBarSet,
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  strategyId: StrategyId = 'GOLD_SCALP',
  frames?: ScalpFrames,
): RawSetup[] {
  const scan =
    strategyId === 'GOLD_SCALP_SWEEP'
      ? scanGoldScalpSweepSetups
      : scanGoldScalpingSetups;
  return scan(bars.h4, bars.h1, params, symbol, frames).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars: bars.h4,
    entryAtBarOpen: true,
  }));
}

function goldScalpH1Setups(
  bars: GoldScalpH1BarSet,
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  frames?: ScalpFrames,
): RawSetup[] {
  return scanGoldScalpingH1Setups(bars.h1, bars.m15, params, symbol, frames).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars: bars.h1,
    entryAtBarOpen: true,
  }));
}

function goldScalpM5Setups(
  bars: GoldScalpM5BarSet,
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  frames?: ScalpFrames,
): RawSetup[] {
  return scanGoldScalpingM5Setups(bars.m5, bars.m1, params, symbol, frames).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars: bars.m5,
    entryAtBarOpen: true,
  }));
}

function srrSetups(bars: PriceBar[], params: StrategyParams, symbol: string, timeframe: string): RawSetup[] {
  return scanSrrSetups(bars, params, symbol).map((setup) => ({
    reason: setup.reason,
    time: setup.entryTime,
    side: setup.side,
    entry: setup.entryPrice,
    stopLoss: setup.stopLoss,
    tp1: setup.takeProfit1,
    tp2: setup.takeProfit2,
    tp3: setup.takeProfit3,
    timeframe,
    bars,
    entryAtBarOpen: true,
  }));
}

function smcSetups(
  smcBars: SmcBarSet,
  params: StrategyParams,
  symbol: string,
  chartTimeframe: number,
  simulationBars: PriceBar[],
): RawSetup[] {
  const scan = scanSmcGold(smcBars, params);
  const label = backtestTimeframeLabel(chartTimeframe);
  return scan.signals.map((signal) => {
    const targets = stretchTargets(symbol, signal.side, signal.entryPrice, signal.stopLoss, signal.takeProfit1, signal.takeProfit);
    return {
      reason: signal.reason,
      time: signal.entryTime,
      side: signal.side,
      entry: roundPx(symbol, signal.entryPrice),
      stopLoss: roundPx(symbol, signal.stopLoss),
      ...targets,
      timeframe: label,
      bars: simulationBars,
    };
  });
}

function indicatorSetups(
  strategyId: StrategyId,
  bars: PriceBar[],
  params: StrategyParams,
  symbol: string,
  timeframe: string,
  /** Live: the candles end now, so a trade that has not reached its SL or TP1 yet still blocks the next one. */
  live = false,
): RawSetup[] {
  const reference = bars[0]?.close ?? 0;
  const setups: RawSetup[] = [];
  let busyUntil = -1;
  for (let i = 1; i < bars.length; i += 1) {
    if (bars[i].time <= busyUntil) continue;
    const signal = strategyId === 'EMA_CROSS'
      ? emaCrossBarSignal(bars, i, params)
      : strategyId === 'RSI_REVERSION'
        ? rsiBarSignal(bars, i, params)
        : evaluateMomentumSignal({ referenceAsk: reference, ask: bars[i].close, movePercent: params.movePercent ?? 0.05 });
    if (signal !== 'BUY' && signal !== 'SELL') continue;
    const levels = buildTradeLevels(symbol, signal, bars[i].close, params);
    const targets = stretchTargets(symbol, signal, levels.entry, levels.stopLoss, levels.takeProfit1, levels.takeProfit2);
    const setup: RawSetup = {
      time: bars[i].time,
      side: signal,
      entry: levels.entry,
      stopLoss: levels.stopLoss,
      ...targets,
      timeframe,
      bars,
    };
    const outcome = simulate(setup, 'TP1', resolveTrailPeakLockPct(params));
    busyUntil = outcome.exit === 'OPEN' ? bars[bars.length - 1].time : bars.find((bar) => bar.time > setup.time && (
      (signal === 'BUY' && (bar.low <= setup.stopLoss || bar.high >= setup.tp1))
      || (signal === 'SELL' && (bar.high >= setup.stopLoss || bar.low <= setup.tp1))
    ))?.time ?? (live ? bars[bars.length - 1].time : setup.time);
    setups.push(setup);
  }
  return setups;
}

export function collectSetups(input: {
  preset: BacktestPreset;
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  barsM15?: PriceBar[];
  smcBars?: SmcBarSet;
  sweepBars?: import('./liquidity-sweep.strategy').SweepBarSet;
  goldScalpBars?: GoldScalpBarSet;
  goldScalpH1Bars?: GoldScalpH1BarSet;
  goldScalpM5Bars?: GoldScalpM5BarSet;
  mtfTrendBars?: MtfTrendBarSet;
  xauusdMrpcScalpBars?: XauusdMrpcScalpBarSet;
  d1Bars?: PriceBar[];
  fromSec: number;
  toSec?: number;
  /** PDH/PDL sweep: "TP1/TP2/TP3 only" closes the trade at that Fib target. */
  exitMode?: BacktestExitChoice;
  maxStopLossPoints?: number;
  /** Live: only signal candles that close from here on are needed (candle clock). */
  signalFromSec?: number;
}): RawSetup[] {
  const {
    preset,
    symbol,
    params,
    bars,
    barsM15,
    smcBars,
    sweepBars,
    goldScalpBars,
    goldScalpH1Bars,
    goldScalpM5Bars,
    mtfTrendBars,
    xauusdMrpcScalpBars,
    d1Bars,
  } = input;
  // The candles of the chosen timeframe are in the strategy's own entry frame (strategies.service.ts, backtestReport).
  const periodSec = barPeriodSeconds(preset.timeframe);
  const scalpFrames: ScalpFrames = { signalSec: periodSec, stopSec: barPeriodSeconds(scalpStopTimeframe(preset.timeframe)) };
  if (preset.strategyId === 'LIQUIDITY_SWEEP' && sweepBars) {
    return finalizeSetups(symbol, sweepSetups(sweepBars, params, symbol, preset.timeframe, bars), params);
  }
  if (isSmcGoldStrategy(preset.strategyId) && smcBars) {
    return finalizeSetups(symbol, smcSetups(smcBars, params, symbol, preset.timeframe, bars), params);
  }
  if (preset.strategyId === 'MSM_SCALP') {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, msmSetups(bars, params, symbol, label), params);
  }
  if (
    (preset.strategyId === 'GOLD_SCALP' || preset.strategyId === 'GOLD_SCALP_2H4' || preset.strategyId === 'GOLD_SCALP_SWEEP')
    && goldScalpBars
  ) {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, goldScalpSetups(goldScalpBars, params, symbol, label, preset.strategyId, scalpFrames), params);
  }
  if (preset.strategyId === 'GOLD_SCALP_H1' && goldScalpH1Bars) {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, goldScalpH1Setups(goldScalpH1Bars, params, symbol, label, scalpFrames), params);
  }
  if (preset.strategyId === 'GOLD_SCALP_M5' && goldScalpM5Bars) {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, goldScalpM5Setups(goldScalpM5Bars, params, symbol, label, scalpFrames), params);
  }
  if (preset.strategyId === 'MTF_TREND_FOLLOWING' && mtfTrendBars) {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(
      symbol,
      mtfTrendSetups(mtfTrendBars, params, symbol, label, input.fromSec, periodSec),
      params,
    );
  }
  if (preset.strategyId === 'SMART_SR_BREAKOUT' && mtfTrendBars) {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(
      symbol,
      smartSrSetups(mtfTrendBars, params, symbol, label, preset.timeframe, bars, input.fromSec),
      params,
    );
  }
  if (preset.strategyId === 'XAUUSD_MRPC_SCALP' && xauusdMrpcScalpBars) {
    const spread = params.maxSpreadPoints ?? 0.35;
    const setups = scanXauusdMrpcScalpSetups(xauusdMrpcScalpBars, params, symbol, spread, periodSec, input.signalFromSec);
    const timeframe = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, xauusdMrpcScalpSetupsToRaw(symbol, setups, xauusdMrpcScalpBars.m5).map((setup) => ({ ...setup, timeframe })), params);
  }
  if (isXauusdMrpcSwingStrategyId(preset.strategyId) && xauusdMrpcScalpBars) {
    const spread = params.maxSpreadPoints ?? 0.35;
    const entryTf = mrpcSwingEntryTf(preset.strategyId) ?? 'H1';
    const displayBars = mrpcSwingDisplayBars(xauusdMrpcScalpBars, preset.strategyId);
    const setups = scanXauusdMrpcSwingSetups(xauusdMrpcScalpBars, params, symbol, spread, {
      fromSec: input.signalFromSec ?? input.fromSec,
      toSec: input.toSec,
    }, entryTf, periodSec);
    const timeframe = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, xauusdMrpcSwingSetupsToRaw(symbol, setups, displayBars).map((setup) => ({ ...setup, timeframe })), params);
  }
  if (preset.strategyId === 'SRR_SCALP') {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, srrSetups(bars, params, symbol, label), params);
  }
  if (preset.strategyId === 'SILVER_BULLET') {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, silverBulletSetups(bars, params, symbol, label), params);
  }
  if (preset.strategyId === 'VOLATILITY_BREAKOUT') {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, volatilitySetups(bars, params, symbol, label, capStopLossPointsDistance(params.stopLossPoints ?? 10)), params);
  }
  if (preset.strategyId === 'XAUUSD_SESSION_BREAKOUT') {
    const label = backtestTimeframeLabel(preset.timeframe);
    const raw = xauusdSessionBreakoutSetups(bars, params, symbol, label);
    const slCapPrice = capStopLossPointsDistance(params.stopLossPoints ?? 10);
    return raw.map((setup) => ({
      ...setup,
      stopLoss: applyGlobalMaxStopLoss(symbol, setup.side, setup.entry, setup.stopLoss, slCapPrice),
    }));
  }
  if (preset.strategyId === 'BREAKOUT_RETEST_FIB') {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, breakoutRetestFibSetups(bars, params, symbol, label), params);
  }
  if (preset.strategyId === ICHIMOKU_ID) {
    const closed = closedIchimokuBars(bars);
    const maxStopPoints = input.maxStopLossPoints;
    return crossSetups(
      scanIchimoku(closed, maxStopPoints ? { ...params, maxStopPoints } : params).trades, closed, symbol, backtestTimeframeLabel(preset.timeframe),
    );
  }
  if (preset.strategyId === GOLD_EMA_ID) {
    const closed = closedIchimokuBars(bars);
    return crossSetups(scanGoldEma(closed, params).trades, closed, symbol, backtestTimeframeLabel(preset.timeframe));
  }
  if (preset.strategyId === PD_MID_SWEEP_ID) {
    return pdMidSweepSetups(bars, params, symbol, backtestTimeframeLabel(preset.timeframe), d1Bars, periodSec);
  }
  if (preset.strategyId === FVG_IFVG_ID) {
    const exitTarget = input.exitMode === 'TP1' ? 1 : input.exitMode === 'TP3' ? 3 : 2;
    // The typed maximum SL is already in params.stopLossPoints; the targets follow from the SL.
    return fvgSetups(bars, { ...params, exitTarget }, symbol, backtestTimeframeLabel(preset.timeframe));
  }
  if (isPdFvgStrategyId(preset.strategyId)) {
    const label = backtestTimeframeLabel(preset.timeframe);
    // SL is already capped (≤ 10 pts) by the strategy engine and its exit is final.
    const exitTarget = input.exitMode === 'TP1' ? 1 : input.exitMode === 'TP2' ? 2 : input.exitMode === 'TP3' ? 3 : input.exitMode === 'TP4' ? 4 : undefined;
    return pdFvgFibVpSetups(bars, exitTarget ? { ...params, exitTarget } : params, symbol, label, d1Bars, input.maxStopLossPoints, periodSec);
  }
  if (preset.strategyId === 'SIDEWAYS_BREAKOUT' || preset.strategyId === 'SIDEWAYS_BREAKOUT_V2' || preset.strategyId === 'SIDEWAYS_BREAKOUT_V3') {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, sidewaysSetups(bars, params, symbol, label, sidewaysLevelMode(preset.strategyId)), params);
  }
  if (preset.strategyId === 'RANGE_TRADING') {
    const label = backtestTimeframeLabel(preset.timeframe);
    return finalizeSetups(symbol, rangeTradingSetups(bars, params, symbol, label), params);
  }
  if (preset.strategyId === 'EMA_200_CROSS') {
    const primary = emaSetups(bars, params, symbol, preset.timeframe, input.fromSec);
    if (!preset.bothTimeframes || !barsM15) return finalizeSetups(symbol, primary, params);
    return finalizeSetups(
      symbol,
      [...primary, ...emaSetups(barsM15, params, symbol, 15, input.fromSec)].sort((a, b) => a.time - b.time),
      params,
    );
  }
  const label = backtestTimeframeLabel(preset.timeframe);
  return finalizeSetups(symbol, indicatorSetups(preset.strategyId, bars, params, symbol, label, input.signalFromSec !== undefined), params);
}

function ladderTargetPoints(setup: RawSetup, targetPrice: number): number {
  return round2(setup.side === 'BUY' ? targetPrice - setup.entry : setup.entry - targetPrice);
}

function ladderTargetResults(
  setup: RawSetup,
  outcome: { exit: BacktestExit; tp1Hit: boolean; tp2Hit: boolean; tp3Hit: boolean },
): BacktestTargetResult[] {
  const resultFor = (touched: boolean): BacktestTargetResult['result'] => {
    if (touched) return 'HIT';
    if (outcome.exit === 'STOP_LOSS') return 'STOP_LOSS';
    return outcome.exit === 'OPEN' ? 'OPEN' : 'STOP_LOSS';
  };
  const tp3Touched = outcome.tp3Hit || outcome.exit === 'TARGET_3';
  return [
    {
      label: 'TP1',
      price: setup.tp1,
      result: resultFor(outcome.tp1Hit),
      points: outcome.tp1Hit ? ladderTargetPoints(setup, setup.tp1) : 0,
    },
    {
      label: 'TP2',
      price: setup.tp2,
      result: resultFor(outcome.tp2Hit),
      points: outcome.tp2Hit ? ladderTargetPoints(setup, setup.tp2) : 0,
    },
    {
      label: 'TP3',
      price: setup.tp3,
      result: resultFor(tp3Touched),
      points: tp3Touched ? ladderTargetPoints(setup, setup.tp3) : 0,
    },
  ];
}

type ScoreInput = {
  symbol: string; lots: number; usdInr: number; spread: number; slippage: number; params: StrategyParams;
  profitProtection?: BacktestProfitProtection; toSec?: number; toUtc?: BarTimeToUtc;
  /** For the realistic result; without it there is none. */
  realistic?: { finer: CandleSeries[]; periodSec: number; spread: number };
};

/** Setups that fill inside their candle, at the first touch of the entry price. */
const FILLS_INSIDE: ReadonlySet<string> = new Set(['XAUUSD_SESSION_BREAKOUT', 'SILVER_BULLET']);

/** The end of the trade by the rules auto trade has (backtestExitRule), or by the strategy's own engine. */
function realisticOutcome(
  setup: RawSetup, strategyId: StrategyId, mode: BacktestExitMode | 'TRAIL', input: ScoreInput, own: { exit: string; exitPrice: number; grossPoints: number },
): { exit: string; exitPrice: number; points: number } | undefined {
  if (!input.realistic || input.profitProtection) return undefined;
  // Only Ichimoku has levels for other symbols; the rest have an SL and targets in gold points.
  if (strategyId !== ICHIMOKU_ID && !isGold(input.symbol)) return undefined;
  // These engines already count the SL first and have no trailing SL inside a candle: only the spread is missing.
  if (setup.engineExit) return { exit: own.exit, exitPrice: own.exitPrice, points: own.grossPoints };
  const rule = backtestExitRule(strategyId, mode, input.params);
  if (rule.trail === 'ATR') return undefined;
  const period = setup.timeframe === 'M15' ? 900 : input.realistic.periodSec;
  const candleEnd = (Math.floor(setup.time / period) + 1) * period;
  const inside = setup.entryAtBarOpen === false || FILLS_INSIDE.has(strategyId);
  const start = inside || setup.entryAtBarOpen || isSmcGoldStrategy(strategyId) ? setup.time : candleEnd;
  const levels = { TP1: setup.tp1, TP2: setup.tp2, TP3: setup.tp3 };
  const end = realisticExit({
    symbol: input.symbol, side: setup.side, entry: setup.entry, stopLoss: setup.stopLoss, start,
    ...(inside ? { touchUntil: candleEnd } : {}), ...(rule.target ? { target: levels[rule.target] } : {}),
    trail: rule.trail, trailFrom: candleEnd, lockPct: rule.lockPct, tp1: setup.tp1, lots: input.lots,
  }, seriesFor(start, input.realistic.finer, setup.bars));
  return { exit: end.exit === 'TARGET' ? `TARGET_${rule.target![2]}` : end.exit, exitPrice: end.exitPrice, points: end.points };
}

function buildOneBacktestTradeRow(
  setup: RawSetup,
  exitMode: BacktestExitMode,
  input: ScoreInput,
  targetLabels: string[],
  ladderExits: boolean,
  strategyId: StrategyId,
  extra?: Pick<BacktestTradeRow, 'challengeDay' | 'challengeLots'>,
): BacktestTradeRow {
  const cost = input.spread + input.slippage;
  const signed = (price: number) => (setup.side === 'BUY' ? price - setup.entry : setup.entry - price);
  // The other strategies are scored as gold: 2 decimals and 100 oz per lot.
  const anySymbol = strategyId === ICHIMOKU_ID;
  const points = anySymbol ? (value: number) => roundIchimokuPrice(input.symbol, value) : round2;
  const protection = input.profitProtection
    ? simulateProfitProtection(setup, input.lots, input.profitProtection, input.toSec)
    : undefined;
  const sessionExit = strategyId === 'XAUUSD_SESSION_BREAKOUT'
    ? simulateXauusdSessionBreakoutExit(
      {
        side: setup.side,
        entry: setup.entry,
        stopLoss: setup.stopLoss,
        tp1: setup.tp1,
        tp2: setup.tp2,
        tp3: setup.tp3,
        time: setup.time,
      },
      setup.bars,
      ladderExits ? 'LADDER' : exitMode,
    )
    : null;
  // SL trail takes the place of the strategy's own trailing SL. Strategies with their own exits have it in their scan.
  const slTrail = slTrailOn(input.params) && !setup.engineExit && !protection
    ? simulateSlTrail(setup, setup.bars, {
      target: (ladderExits ? 'TP3' : exitMode) as SlTrailTarget, symbol: input.symbol,
      fromEntryBarInclusive: setup.entryAtBarOpen === false || strategyId === 'XAUUSD_SESSION_BREAKOUT',
    })
    : undefined;
  const outcome = protection ?? slTrail ?? (sessionExit
    ? {
      exit: sessionExit.exit as BacktestExit,
      exitPrice: sessionExit.exitPrice,
      exitTime: sessionExit.exitTime,
      tp1Hit: sessionExit.tp1Hit,
      tp2Hit: sessionExit.tp2Hit,
      tp3Hit: sessionExit.tp3Hit,
    }
    : ladderExits
      ? runLadderSimulation(strategyId, setup, input.symbol, input.params)
      : simulate(setup, exitMode, resolveTrailPeakLockPct(input.params)));
  const peakLockPct = resolveTrailPeakLockPct(input.params);
  const ownResult = Boolean(ladderExits || protection || setup.engineExit || slTrail);
  const targets = ownResult
    ? ladderTargetResults(setup, outcome)
    : targetSpecs(setup).map((spec) => targetResult(setup, spec, peakLockPct));
  const grossPoints = protection
    ? protection.exit === 'OPEN' ? 0 : round2(protection.grossPoints)
    : slTrail
    ? points(slTrail.stepPrice === undefined ? signed(slTrail.exitPrice) : slTrailPoints(signed(slTrail.stepPrice), signed(slTrail.exitPrice), input.lots))
    : setup.engineExit?.parts
    ? points(slTrailPoints(setup.engineExit.parts.step, setup.engineExit.parts.rest, input.lots))
    : setup.engineExit?.grossPoints !== undefined
    ? round2(setup.engineExit.grossPoints)
    : ladderExits && strategyId === 'XAUUSD_SESSION_BREAKOUT'
    ? sessionBreakoutLadderGrossPoints(
        {
          side: setup.side,
          entryPrice: setup.entry,
          stopLoss: setup.stopLoss,
          takeProfit1: setup.tp1,
          takeProfit2: setup.tp2,
          takeProfit3: setup.tp3,
        },
        {
          exit: outcome.exit as SessionBreakoutSimOutcome['exit'],
          exitPrice: outcome.exitPrice,
          exitTime: outcome.exitTime,
          tp1Hit: outcome.tp1Hit,
          tp2Hit: outcome.tp2Hit,
          tp3Hit: outcome.tp3Hit,
        },
      )
    : ladderExits
    ? emaLadderReportGrossPoints(
        {
          side: setup.side,
          entryPrice: setup.entry,
          takeProfit1: setup.tp1,
          takeProfit2: setup.tp2,
          takeProfit3: setup.tp3,
        },
        outcome,
      )
    : points(setup.side === 'BUY' ? outcome.exitPrice - setup.entry : setup.entry - outcome.exitPrice);
  const netPoints = protection?.exit === 'OPEN' ? 0 : points(grossPoints - cost * (protection?.costVolume ?? 1));
  const hit = (label: string) => targets.find((target) => target.label === label)?.result === 'HIT';
  const real = realisticOutcome(setup, strategyId, ladderExits ? 'TRAIL' : exitMode, input, { exit: outcome.exit, exitPrice: outcome.exitPrice, grossPoints });
  const realNet = real && points(real.points - input.realistic!.spread);
  const usdOf = (value: number) => (anySymbol ? round2(pointsToUsd(input.symbol, value, input.lots, setup.entry) ?? 0) : round2(value * input.lots * 100));
  const utcTime = input.toUtc ? input.toUtc(setup.time) : setup.time;
  const pnlUsd = usdOf(netPoints);
  return {
    time: utcTime,
    timeIst: formatIst(utcTime),
    timeGold: formatGoldTime(utcTime),
    timeframe: setup.timeframe,
    side: setup.side,
    entry: setup.entry,
    stopLoss: setup.stopLoss,
    tp1: setup.tp1,
    tp2: setup.tp2,
    tp3: setup.tp3,
    ...(setup.tp4 !== undefined ? { tp4: setup.tp4 } : {}),
    targets,
    exit: outcome.exit,
    exitPrice: roundPx(input.symbol, outcome.exitPrice),
    ...(protection?.stopGap ? { stopGap: true } : {}),
    grossPoints,
    netPoints,
    pnlUsd,
    pnlInr: round2(pnlUsd * input.usdInr),
    tp1Hit: ownResult ? outcome.tp1Hit : hit('TP1'),
    tp2Hit: ownResult ? outcome.tp2Hit : hit('TP2'),
    tp3Hit: ownResult ? outcome.tp3Hit || outcome.exit === 'TARGET_3' : hit('TP3'),
    ...(setup.engineExit?.maxFavorablePrice !== undefined
      ? {
        maxFavorablePrice: roundPx(input.symbol, setup.engineExit.maxFavorablePrice),
        maxFavorablePoints: setup.engineExit.maxFavorablePoints ?? 0,
        targetsTouched: (setup.engineExit.targetsHit ?? []).filter(Boolean).length,
      }
      : {}),
    ...(real && realNet !== undefined ? {
      realistic: {
        exit: real.exit, exitPrice: roundPx(input.symbol, real.exitPrice), netPoints: realNet,
        pnlUsd: usdOf(realNet), pnlInr: round2(usdOf(realNet) * input.usdInr),
      },
    } : {}),
    ...extra,
  };
}

function summarizeBacktestTradeRows(
  trades: BacktestTradeRow[],
  usdInr: number,
  targetLabels: string[],
  round: (value: number) => number = round2,
): BacktestReport['summary'] {
  const closed = trades.filter((trade) => trade.exit !== 'OPEN');
  const wins = closed.filter((trade) => trade.netPoints > 0);
  const losses = closed.filter((trade) => trade.netPoints < 0);
  const breakeven = closed.filter((trade) => trade.netPoints === 0);
  const grossPoints = round(closed.reduce((sum, trade) => sum + trade.grossPoints, 0));
  const netPoints = round(closed.reduce((sum, trade) => sum + trade.netPoints, 0));
  const winPoints = round(wins.reduce((sum, trade) => sum + trade.netPoints, 0));
  const lossPoints = round(losses.reduce((sum, trade) => sum + trade.netPoints, 0));
  const pnlUsd = round2(closed.reduce((sum, trade) => sum + trade.pnlUsd, 0));
  const pnlInr = round2(closed.reduce((sum, trade) => sum + trade.pnlInr, 0));
  const profitGross = wins.reduce((sum, trade) => sum + trade.netPoints, 0);
  const lossGross = Math.abs(losses.reduce((sum, trade) => sum + trade.netPoints, 0));
  let equity = 0;
  let peak = 0;
  let maxDrawdownUsd = 0;
  for (const trade of closed) {
    equity = round2(equity + trade.pnlUsd);
    peak = Math.max(peak, equity);
    maxDrawdownUsd = Math.max(maxDrawdownUsd, round2(peak - equity));
  }
  const real = trades.flatMap((trade) => (trade.realistic && trade.realistic.exit !== 'OPEN' ? [trade.realistic] : []));
  return {
    ...(trades.some((trade) => trade.realistic) ? { realistic: realisticSummary(real, round) } : {}),
    signals: closed.length,
    wins: wins.length,
    losses: losses.length,
    breakeven: breakeven.length,
    winRate: closed.length ? round2((wins.length / closed.length) * 100) : 0,
    profitFactor: lossGross > 0 ? round2(profitGross / lossGross) : null,
    grossPoints,
    netPoints,
    winPoints,
    lossPoints,
    pnlUsd,
    pnlInr,
    maxDrawdownUsd,
    maxDrawdownInr: round2(maxDrawdownUsd * usdInr),
    tp1Hits: closed.filter((trade) => trade.tp1Hit).length,
    tp2Hits: closed.filter((trade) => trade.tp2Hit).length,
    tp3Hits: closed.filter((trade) => trade.tp3Hit).length,
    tpHitsAny: closed.filter((trade) => trade.tp1Hit || trade.tp2Hit || trade.tp3Hit).length,
    slHits: closed.filter((trade) => trade.exit === 'STOP_LOSS').length,
    targetLabels,
    targetHits: targetLabels.map((label) =>
      closed.filter((trade) => trade.targets.some((target) => target.label === label && target.result === 'HIT')).length,
    ),
  };
}

function scoreBacktestTrades(
  setups: RawSetup[],
  exitMode: BacktestExitMode,
  input: ScoreInput,
  targetLabels: string[],
  ladderExits: boolean,
  strategyId: StrategyId,
): { trades: BacktestTradeRow[]; summary: BacktestReport['summary'] } {
  const trades = setups.map((setup) => buildOneBacktestTradeRow(setup, exitMode, input, targetLabels, ladderExits, strategyId));
  const round = strategyId === ICHIMOKU_ID ? (value: number) => roundIchimokuPrice(input.symbol, value) : round2;
  return {
    trades: trades.slice().reverse(),
    summary: summarizeBacktestTradeRows(trades, input.usdInr, targetLabels, round),
  };
}

export function scoreBacktestTradesWithChallengePlan(
  setups: RawSetup[],
  exitMode: BacktestExitMode,
  input: ScoreInput,
  targetLabels: string[],
  ladderExits: boolean,
  challengeStartDateIst: string,
  challengeTier: ChallengeCapitalTier = '100_1000',
): {
  trades: BacktestTradeRow[];
  summary: BacktestReport['summary'];
  challengePlan: BacktestChallengePlanSummary;
} {
  const tier = resolveChallengeTier(challengeTier);
  const startBal = challengeStartBalance(tier);
  const targetBal = challengeTargetBalance(tier);
  const sorted = [...setups].sort((a, b) => a.time - b.time);
  const trades: BacktestTradeRow[] = [];
  let cumulativeUsd = 0;
  let istDay = '';
  let opensToday = 0;
  let realizedToday = 0;

  for (const setup of sorted) {
    if (startBal + cumulativeUsd >= targetBal) break;
    const now = new Date((input.toUtc ? input.toUtc(setup.time) : setup.time) * 1000);
    const dayIndex = challengeDayIndexFromStart(challengeStartDateIst, now);
    if (dayIndex > CHALLENGE_MAX_DAYS) break;

    const dayKey = istCalendarDayKey(now);
    if (dayKey !== istDay) {
      istDay = dayKey;
      opensToday = 0;
      realizedToday = 0;
    }

    const snap = evaluateChallengeRuntime({
      tier,
      startDateIst: challengeStartDateIst,
      opensToday,
      realizedUsdToday: realizedToday,
      realizedUsdSinceStart: cumulativeUsd,
      now,
    });
    if (challengeBlocksNewEntry(snap)) continue;

    const planLots = snap.row.lotSize;
    const challengeSetup: RawSetup = {
      ...setup,
      stopLoss: challengeStopLossFromEntry(input.symbol, setup.side, setup.entry),
    };
    const trade = buildOneBacktestTradeRow(
      challengeSetup,
      exitMode,
      { ...input, lots: planLots },
      targetLabels,
      ladderExits,
      'SMC_GOLD_CHALLENGE',
      { challengeDay: dayIndex, challengeLots: planLots },
    );
    trades.push(trade);
    opensToday += 1;
    if (trade.exit !== 'OPEN') {
      realizedToday = round2(realizedToday + trade.pnlUsd);
      cumulativeUsd = round2(cumulativeUsd + trade.pnlUsd);
    }
  }

  const endPlanBalanceUsd = round2(startBal + cumulativeUsd);
  const dailyBreakdown = buildChallengeDailyBreakdown(trades, challengeStartDateIst, tier);
  return {
    trades: trades.slice().reverse(),
    summary: summarizeBacktestTradeRows(trades, input.usdInr, targetLabels),
    challengePlan: {
      tier,
      tierLabel: challengeTierLabel(tier),
      startDateIst: challengeStartDateIst,
      startBalanceUsd: startBal,
      targetBalanceUsd: targetBal,
      endPlanBalanceUsd,
      netPlanPnlUsd: round2(cumulativeUsd),
      targetReached: endPlanBalanceUsd >= targetBal,
      tradesTaken: trades.length,
      maxTradesPerDay: 999,
      stopLossPips: CHALLENGE_SL_PIPS,
      dailyBreakdown,
      note:
        'Plan table = daily profit cap (stop new entries when met) and lots — not guaranteed profit. No daily 2-trade cap.',
    },
  };
}

function buildChallengeDailyBreakdown(
  trades: BacktestTradeRow[],
  challengeStartDateIst: string,
  tier: ChallengeCapitalTier = '100_1000',
): BacktestChallengeDayRow[] {
  const byDay = new Map<number, { dateIst: string; rows: BacktestTradeRow[] }>();
  for (const trade of trades) {
    const dayIndex =
      trade.challengeDay ?? challengeDayIndexFromStart(challengeStartDateIst, new Date(trade.time * 1000));
    const dateIst = trade.timeIst.split(/\s+/)[0] ?? '—';
    const bucket = byDay.get(dayIndex) ?? { dateIst, rows: [] };
    bucket.rows.push(trade);
    bucket.dateIst = dateIst;
    byDay.set(dayIndex, bucket);
  }
  const indices = [...byDay.keys()].sort((a, b) => a - b);
  const lastIndex = indices.length > 0 ? Math.max(...indices) : 0;
  const span = Math.min(CHALLENGE_MAX_DAYS, Math.max(lastIndex, 1));
  const out: BacktestChallengeDayRow[] = [];
  for (let dayIndex = 1; dayIndex <= span; dayIndex += 1) {
    const plan = challengeRowForIndex(dayIndex, tier);
    const bucket = byDay.get(dayIndex);
    const closed = (bucket?.rows ?? []).filter((row) => row.exit !== 'OPEN');
    const realizedUsd = round2(closed.reduce((sum, row) => sum + row.pnlUsd, 0));
    const startMs = new Date(`${challengeStartDateIst}T00:00:00+05:30`).getTime();
    const dateIst =
      bucket?.dateIst
      ?? dateFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
        new Date(startMs + (dayIndex - 1) * 86_400_000),
      );
    out.push({
      dayIndex,
      dateIst,
      dailyProfitTargetUsd: plan.dailyProfitTargetUsd,
      planBalanceTargetUsd: plan.targetBalanceUsd,
      lotSize: plan.lotSize,
      trades: bucket?.rows.length ?? 0,
      realizedUsd,
      metDailyTarget: realizedUsd >= plan.dailyProfitTargetUsd,
    });
  }
  return out;
}

function ichimokuNote(symbol: string): string {
  const money = pointsToUsd(symbol, 1, 1, 1) === undefined
    ? ' USD P/L is not available for this symbol (use the points).'
    : ' USD P/L uses standard lot sizes (FX 100,000 · gold 100 oz · crypto 1 coin); your broker may differ.';
  return ` There is no fixed target: the trade ends when the cloud crosses back, and TP1 / TP2 / TP3 all show that price.${money}`;
}

export function buildBacktestReport(reportInput: {
  preset: BacktestPreset;
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  barsM15?: PriceBar[];
  smcBars?: SmcBarSet;
  sweepBars?: import('./liquidity-sweep.strategy').SweepBarSet;
  goldScalpBars?: GoldScalpBarSet;
  goldScalpH1Bars?: GoldScalpH1BarSet;
  goldScalpM5Bars?: GoldScalpM5BarSet;
  mtfTrendBars?: MtfTrendBarSet;
  xauusdMrpcScalpBars?: XauusdMrpcScalpBarSet;
  d1Bars?: PriceBar[];
  fromDate: string;
  toDate: string;
  fromSec: number;
  toSec: number;
  lots: number;
  usdInr: number;
  rateSource: 'live' | 'manual';
  spread: number;
  slippage: number;
  exitMode: BacktestExitChoice;
  tradingDays?: 'ALL' | 'MON_WED';
  loadedAt: string;
  challengeTier?: ChallengeCapitalTier;
  historyProvider?: 'MT5' | 'public';
  profitProtection?: BacktestProfitProtection;
  /** SL typed on the backtest screen: the strategy's own SL is kept, but never wider than this. */
  maxStopLossPoints?: number;
  /** Smaller candles for the realistic result. */
  finer?: CandleSeries[];
  /** Broker spread, for the realistic result of symbols other than gold. */
  brokerSpread?: number;
  dataWarning?: string;
}): BacktestReport {
  // Candle times are broker server time: dates shown and filtered in IST need real UTC. Strategies still get raw bars.
  const toUtc = barTimeToUtc(reportInput.bars);
  // The challenge plan has its own fixed SL, and Gold 40/75 EMA its own setting for it.
  const goldEma = reportInput.preset.strategyId === GOLD_EMA_ID;
  const maxStop = goldEma || reportInput.preset.strategyId === 'SMC_GOLD_CHALLENGE' ? undefined : reportInput.maxStopLossPoints;
  const params = maxStop
    ? { ...reportInput.params, stopLossPoints: Math.min(capStopLossPointsDistance(reportInput.params.stopLossPoints ?? 10), maxStop) }
    : reportInput.params;
  // SL trail and profit protection both close a part early: with SL trail on, only that rule is used.
  const slTrail = slTrailOn(params);
  const cost = reportInput.spread + reportInput.slippage;
  const realisticSpread = cost > 0 ? cost : isGold(reportInput.symbol) ? REALISTIC_GOLD_SPREAD : reportInput.brokerSpread ?? 0;
  const input = {
    ...reportInput, params, toUtc, ...(slTrail ? { profitProtection: undefined } : {}),
    realistic: { finer: reportInput.finer ?? [], periodSec: barPeriodSeconds(reportInput.preset.timeframe), spread: realisticSpread },
  };
  const inRange = (setup: RawSetup) => {
    const time = toUtc(setup.time);
    return setupInBacktestRange(time, input.fromSec, input.toSec, input.fromDate, input.toDate)
      && tradeOnSelectedDays(time, tradingDays);
  };
  // Ichimoku skips a trade whose SL is wider than the typed maximum; every other strategy moves its SL closer.
  const ichimoku = reportInput.preset.strategyId === ICHIMOKU_ID;
  const setupsInRange = (exit: BacktestExitChoice) => {
    const setups = collectSetups({ ...input, exitMode: exit, maxStopLossPoints: maxStop }).filter(inRange);
    if (!maxStop || ichimoku) return setups;
    return setups.map((setup) => ({
      ...setup,
      stopLoss: applyGlobalMaxStopLoss(input.symbol, setup.side, setup.entry, setup.stopLoss, maxStop),
    }));
  };
  const tradingDays = input.tradingDays === 'MON_WED' ? 'MON_WED' : 'ALL';
  const ladderExits =
    input.preset.strategyId === 'EMA_200_CROSS'
    || input.preset.strategyId === 'MTF_TREND_FOLLOWING'
    || input.preset.strategyId === 'SMART_SR_BREAKOUT'
    || input.preset.strategyId === 'XAUUSD_MRPC_SCALP'
    || isXauusdMrpcSwingStrategyId(input.preset.strategyId)
    || (!ichimoku && !goldEma && (input.exitMode === 'ALL' || input.exitMode === 'LADDER'));
  const exitMode: BacktestExitChoice = ladderExits ? 'LADDER' : ichimoku || goldEma ? 'ALL' : input.exitMode;
  const targetLabels = ['TP1', 'TP2', 'TP3'];
  // TP4 is only a PDH/PDL sweep exit (set on its setups); everything else scores it as TP3.
  const singleMode: BacktestExitMode = input.exitMode === 'TP4' ? 'TP3' : (input.exitMode as BacktestExitMode);
  const all = setupsInRange(input.exitMode);
  let exitResults: BacktestReport['exitResults'];
  let summary: BacktestReport['summary'];
  let trades: BacktestTradeRow[];
  let challengePlan: BacktestChallengePlanSummary | undefined;
  const useChallengePlan = input.preset.strategyId === 'SMC_GOLD_CHALLENGE';
  if (useChallengePlan) {
    const mode = ladderExits ? 'TP1' : singleMode;
    const scored = scoreBacktestTradesWithChallengePlan(
      all,
      mode,
      input,
      targetLabels,
      ladderExits,
      input.fromDate,
      resolveChallengeTier(input.challengeTier),
    );
    summary = scored.summary;
    trades = scored.trades;
    challengePlan = scored.challengePlan;
  } else if (ladderExits) {
    const scored = scoreBacktestTrades(all, 'TP1', input, targetLabels, true, input.preset.strategyId);
    summary = scored.summary;
    trades = scored.trades;
    // Per-TP sheets are hypothetical (fixed exit at TP1/TP2/TP3 or SL), not profit protection.
    const tpOnlyInput = input.profitProtection
      ? { ...input, profitProtection: undefined }
      : input;
    // PDH/PDL sweep: each TP sheet is its own run that closes the trade at that Fib target.
    const setupsFor = (mode: BacktestExitMode | 'TP4') => isPdFvgStrategyId(input.preset.strategyId) || input.preset.strategyId === FVG_IFVG_ID
      ? setupsInRange(mode)
      : all;
    exitResults = [
      { exitMode: 'TP1', ...scoreBacktestTrades(setupsFor('TP1'), 'TP1', tpOnlyInput, targetLabels, false, input.preset.strategyId) },
      { exitMode: 'TP2', ...scoreBacktestTrades(setupsFor('TP2'), 'TP2', tpOnlyInput, targetLabels, false, input.preset.strategyId) },
      { exitMode: 'TP3', ...scoreBacktestTrades(setupsFor('TP3'), 'TP3', tpOnlyInput, targetLabels, false, input.preset.strategyId) },
      ...(isPdFvgStrategyId(input.preset.strategyId)
        ? [{ exitMode: 'TP4' as const, ...scoreBacktestTrades(setupsFor('TP4'), 'TP3', tpOnlyInput, targetLabels, false, input.preset.strategyId) }]
        : []),
      { exitMode: 'ALL', summary: scored.summary, trades: scored.trades },
    ];
  } else {
    const scored = scoreBacktestTrades(all, singleMode, input, targetLabels, false, input.preset.strategyId);
    summary = scored.summary;
    trades = scored.trades;
  }
  const first = input.bars[0];
  const last = input.bars[input.bars.length - 1];
  const dayNote =
    tradingDays === 'MON_WED'
      ? ' Only Monday, Tuesday, and Wednesday (IST) are included. Saturday and Sunday are excluded.'
      : ' Saturday and Sunday (IST) are excluded — market closed.';
  const challengeNote = challengePlan
    ? ` Challenge plan from ${challengePlan.startDateIst} (IST day 1): plan balance $${challengePlan.startBalanceUsd} → $${challengePlan.endPlanBalanceUsd.toFixed(2)}${challengePlan.targetReached ? ' (target hit)' : ''}; ${challengePlan.tradesTaken} trades (daily profit cap & plan lots).`
    : '';
  const providerNote =
    input.historyProvider === 'public'
      ? ` Candle source: free Yahoo data, not your broker.${/^(XAUUSD|GOLD)/i.test(input.symbol) ? ' Gold is the futures price (GC=F), which differs from XAUUSD spot by some points.' : ''} Connect MT5 for exact symbol history.`
      : '';
  const protection = input.profitProtection;
  const protectionNote = protection
    ? ` ${protection.mode} protection: minimum ${protection.mode === 'AUTO' ? `${protection.minRiskPct}% of initial risk` : `${protection.minPeakPoints} points`}, first retrace ${protection.retracePct}%, close ${protection.bookPct}%${protection.mode === 'TELEGRAM' ? `, full close retrace ${protection.fullCloseRetracePct}%, re-entry ${protection.reEntryEnabled ? `on (SL ${protection.reEntrySlPoints} points, max cycles ${protection.maxCycles || 'unlimited'})` : 'off'}` : ''}. Strategy entries use adverse wick first, fixed TP3 and SL. The entry candle is used only when entry at its open is established; otherwise simulation starts on the next candle. Gaps through the SL are filled at the candle open and may exceed the stop distance. Partial closes and re-entries are combined: the table shows the original SL and final exit. XAUUSD P/L assumes 100 oz per lot; contract specifications can differ. Live polling, broker execution, auto-trade re-entry, opposite-signal exits, spread changes and commissions are not simulated. Telegram re-entry is limited to before TP3 and original SL. Open trades (including partial closes) are excluded from totals.`
    : '';
  const slTrailNote = slTrail && input.preset.strategyId !== PD_MID_SWEEP_ID
    ? ' SL trail: at the first level half of the lot is closed and the SL of the rest moves to the entry; a lot that cannot be halved (0.01) is held whole.'
    : '';
  const mrpcSwing = isXauusdMrpcSwingStrategyId(input.preset.strategyId);
  const mrpcSwingBars = mrpcSwing ? input.xauusdMrpcScalpBars : undefined;
  const mrpcSwingTf = mrpcSwing ? mrpcSwingEntryTf(input.preset.strategyId) ?? 'H1' : null;
  const mrpcSwingBarLen = mrpcSwingBars
    ? (mrpcSwingTf === 'H4' ? mrpcSwingBars.h4.length : mrpcSwingBars.h1.length)
    : 0;
  const mrpcSwingFrame = backtestTimeframeLabel(input.preset.timeframe);
  const mrpcSwingMinBars = mrpcSwingTf === 'H4' ? 40 : 80;
  const swingNote =
    mrpcSwing && all.length === 0
      ? !mrpcSwingBars || mrpcSwingBarLen < mrpcSwingMinBars
        ? ` MRPC Swing (${mrpcSwingFrame}) needs ~${mrpcSwingMinBars}+ ${mrpcSwingFrame} candles (loaded ${mrpcSwingBarLen}); connect MT5 and widen the date range.`
        : ` MRPC Swing (${mrpcSwingFrame}): history loaded but no trend setups matched — try a longer range or check symbol XAUUSD.`
      : '';
  const historyNote = !first
    ? `No candles were returned for this symbol.${providerNote}${dayNote}${challengeNote}${swingNote}`
    : toUtc(first.time) > input.fromSec
      ? `${input.historyProvider === 'public' ? 'Free' : 'Terminal'} history starts ${formatIst(toUtc(first.time))}. Dates before that are not in this run.${providerNote}${dayNote}${challengeNote}${swingNote}`
      : `Simulated on ${input.bars.length} candles from ${formatIst(toUtc(first.time))} to ${formatIst(toUtc(last.time))}. Not live performance.${providerNote}${dayNote}${challengeNote}${swingNote}`;
  const period = barPeriodSeconds(input.preset.timeframe);
  const stale = !last || toUtc(last.time) + period * 3 < input.toSec;
  return {
    presetId: input.preset.id,
    strategyName: input.preset.name,
    description: input.preset.description,
    symbol: input.symbol,
    fromDate: input.fromDate,
    toDate: input.toDate,
    lots: input.lots,
    usdInr: input.usdInr,
    rateSource: input.rateSource,
    spread: input.spread,
    slippage: input.slippage,
    exitMode,
    tradingDays,
    exitResults,
    challengePlan,
    historyNote: `${historyNote}${maxStop ? ichimoku ? ` Max SL: trades with an SL wider than ${maxStop} points were skipped.` : ` Max SL: the strategy SL is used, but never wider than ${maxStop} points from entry.` : ''}${ichimoku ? ichimokuNote(input.symbol) : ''}${protectionNote}${slTrailNote} Pips: XAUUSD 0.1 · JPY 0.01 · other 0.0001 per pip.`,
    profitProtection: input.profitProtection,
    dataHealth: {
      status: input.bars.length ? 'ok' : 'empty',
      provider: input.historyProvider === 'public' ? 'public' : 'MT5',
      lastSuccess: input.loadedAt,
      lastClosedCandle: last ? formatIst(toUtc(last.time)) : '—',
      stale,
      bars: input.bars.length + (input.barsM15?.length ?? 0),
    },
    summary,
    trades,
    ...(summary.realistic ? { realisticNote: realisticNote(realisticSpread, input.finer ?? [], all.some((setup) => setup.engineExit), toUtc) } : {}),
    ...(input.dataWarning ? { dataWarning: input.dataWarning } : {}),
  };
}

function realisticNote(spread: number, finer: CandleSeries[], ownEngine: boolean, toUtc: BarTimeToUtc): string {
  const paid = spread > 0 ? `a spread of ${Number(spread.toFixed(5))} is paid on every trade` : 'no spread is known for this symbol';
  if (ownEngine) return `Same trades as the backtest, but ${paid}.`;
  const used = finer.filter(({ bars }) => bars.length).sort((a, b) => a.periodSec - b.periodSec)
    .map(({ periodSec, bars }) => `${backtestTimeframeLabel(periodSec / 60)} from ${istCalendarDate(toUtc(bars[0].time))}`);
  return `Same entries as the backtest, but each trade is followed on smaller candles${used.length ? ` (${used.join(', ')})` : ' where there are any'}: `
    + `an SL hit in the entry candle counts, the trailing SL follows only prices already seen, a trade never earns more than its target, and ${paid}. For days without M1 candles it is a rougher estimate.`;
}
