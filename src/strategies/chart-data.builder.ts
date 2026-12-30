import { isPdFvgStrategyId, PriceBar, StrategyId, StrategyParams } from './strategy.types';
import { emaCrossBarSignal } from './ema-cross.strategy';
import { evaluateMomentumSignal } from './momentum.strategy';
import { rsiBarSignal } from './rsi-reversion.strategy';
import { runBacktest } from './strategy-runner';
import { buildTradeLevels } from './chart-trade-levels.util';
import { simulateStrategyTrades } from './strategy-trade-engine';
import { ema200Lines, scanEma200Crosses } from './ema-200-cross.strategy';
import {
  resolveLiquiditySweepMode,
  scanLiquiditySweepSetups,
  SWEEP_STRATEGY_EXITS,
  SweepBarSet,
  sweepBarsForMode,
} from './liquidity-sweep.strategy';
import { scanSmcGold } from './smc/smc-gold.strategy';
import { scanGoldScalpSweepSetups } from './gold-scalp-sweep.strategy';
import { scanGoldScalpingH1Setups, type GoldScalpH1BarSet } from './gold-scalping-h1.strategy';
import { scanGoldScalpingM5Setups, type GoldScalpM5BarSet } from './gold-scalping-m5.strategy';
import { scanGoldScalpingSetups, type GoldScalpBarSet } from './gold-scalping.strategy';
import { scanMsmSetups } from './msm-scalp.strategy';
import { scanXauusdMrpcScalpSetups } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import { scanXauusdMrpcSwingSetups } from './xauusd-mrpc-swing/xauusd-mrpc-swing.strategy';
import { XauusdMrpcScalpBarSet } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';
import { scanSrrSetups } from './srr-scalp.strategy';
import { scanSilverBulletSetups } from './silver-bullet.strategy';
import { donchianLines, scanVolatilityBreakoutSetups } from './volatility-breakout.strategy';
import { scanXauusdSessionBreakoutSetups } from './xauusd-session-breakout.strategy';
import { closedFvgBars, FVG_IFVG_ID, scanFvg } from './fvg/fvg-ifvg.strategy';
import { closedPdMidSweepBars, PD_MID_SWEEP_ID, scanPdMidSweep } from './pd-mid-sweep.strategy';
import { GOLD_EMA_FAST, GOLD_EMA_ID, GOLD_EMA_SLOW, scanGoldEma, type GoldEmaTrade } from './gold-ema.strategy';
import { closedIchimokuBars, roundIchimokuPrice } from './ichimoku-cloud.live';
import { ICHIMOKU_ID, scanIchimoku, type IchimokuTrade } from './ichimoku-cloud.strategy';
import { mt5PeriodSeconds } from './strategy-bar-timeframe.util';
import { type MtfTrendBarSet } from './mtf-trend-following.strategy';
import { scanSmartSrBreakoutSetups } from './smart-sr-breakout.strategy';
import {
  latestSidewaysRange,
  scanSidewaysBreakoutSetups,
  sidewaysEmaLines,
  sidewaysLevelMode,
  sidewaysRsiPoints,
} from './sideways-breakout.strategy';
import { latestActiveRange, scanRangeTradingSetups } from './range-trading.strategy';
import {
  type ChartFibDrawing,
  latestBreakoutRetestRange,
  resolveChartFibDrawing,
  scanBreakoutRetestFibSetups,
} from './breakout-retest-fib.strategy';
import { buildPdSweepFvgChartData } from './pd-sweep-fvg.chart';
import { SmcBarSet } from './smc/smc.types';
import { setupInBacktestRange } from './backtest-report';

export function emaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0];
  for (let i = 0; i < values.length; i += 1) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function rsiSeries(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = [];
  for (let i = 0; i < closes.length; i += 1) {
    if (i < period) {
      out.push(null);
      continue;
    }
    let gains = 0;
    let losses = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      const delta = closes[j] - closes[j - 1];
      if (delta >= 0) gains += delta;
      else losses -= delta;
    }
    if (losses === 0) out.push(100);
    else out.push(100 - 100 / (1 + gains / losses));
  }
  return out;
}

function barSignal(strategyId: StrategyId, bars: PriceBar[], index: number, params: StrategyParams) {
  if (strategyId === 'AI_MOMENTUM') {
    const movePercent = params.movePercent ?? 0.05;
    const reference = bars[0]?.close ?? bars[index].close;
    return evaluateMomentumSignal({ referenceAsk: reference, ask: bars[index].close, movePercent });
  }
  if (strategyId === 'EMA_CROSS') return emaCrossBarSignal(bars, index, params);
  if (strategyId === 'SMC_GOLD_PRO' || strategyId === 'SMC_GOLD_CHALLENGE' || strategyId === 'EMA_200_CROSS' || strategyId === 'LIQUIDITY_SWEEP' || strategyId === 'SRR_SCALP' || strategyId === 'MSM_SCALP' || strategyId === 'SIDEWAYS_BREAKOUT' || strategyId === 'SIDEWAYS_BREAKOUT_V2' || strategyId === 'SIDEWAYS_BREAKOUT_V3' || strategyId === 'SILVER_BULLET' || strategyId === 'VOLATILITY_BREAKOUT' || strategyId === 'XAUUSD_SESSION_BREAKOUT' || strategyId === 'BREAKOUT_RETEST_FIB' || isPdFvgStrategyId(strategyId) || strategyId === PD_MID_SWEEP_ID || strategyId === ICHIMOKU_ID || strategyId === GOLD_EMA_ID || strategyId === FVG_IFVG_ID || strategyId === 'GOLD_SCALP' || strategyId === 'GOLD_SCALP_2H4' || strategyId === 'GOLD_SCALP_SWEEP' || strategyId === 'GOLD_SCALP_H1' || strategyId === 'GOLD_SCALP_M5' || strategyId === 'RANGE_TRADING' || strategyId === 'MTF_TREND_FOLLOWING' || strategyId === 'SMART_SR_BREAKOUT') {
    return 'HOLD';
  }
  return rsiBarSignal(bars, index, params);
}

export interface ChartLinePoint {
  time: number;
  value: number;
}

export interface ChartMarker {
  time: number;
  position: 'aboveBar' | 'belowBar';
  shape: 'arrowUp' | 'arrowDown' | 'circle';
  text: string;
  color: string;
}

export interface ChartTradeSetup {
  time: number;
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3?: number;
}

/** Filled price/time rectangle (PDH–PDL range, FVG zones). */
export interface ChartBox {
  id: string;
  fromTime: number;
  toTime: number;
  top: number;
  bottom: number;
  fill: string;
  border: string;
  label?: string;
}

export interface ChartDataPayload {
  symbol: string;
  timeframe: number;
  strategyId: StrategyId;
  bars: PriceBar[];
  overlays: Array<{
    id: string;
    title: string;
    color: string;
    lineStyle?: number;
    points: ChartLinePoint[];
  }>;
  rsi: ChartLinePoint[];
  markers: ChartMarker[];
  tradeSetups: ChartTradeSetup[];
  bands?: { upper: ChartLinePoint[]; lower: ChartLinePoint[]; middle: ChartLinePoint[] };
  signalNote?: string;
  showRsi?: boolean;
  fibDrawing?: ChartFibDrawing;
  boxes?: ChartBox[];
  pnl: {
    totalTrades: number;
    wins: number;
    losses: number;
    winRate: number;
    netPoints: number;
  };
}

function unifiedChartTrades(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  smcBars?: SmcBarSet;
  sweepBars?: SweepBarSet;
  goldScalpBars?: GoldScalpBarSet;
  goldScalpH1Bars?: GoldScalpH1BarSet;
  goldScalpM5Bars?: GoldScalpM5BarSet;
  mtfTrendBars?: MtfTrendBarSet;
  xauusdMrpcScalpBars?: XauusdMrpcScalpBarSet;
  d1Bars?: PriceBar[];
  fromSec?: number;
}) {
  return simulateStrategyTrades(input);
}

function levelSegment(fromTime: number, toTime: number, price: number): ChartLinePoint[] {
  const end = toTime > fromTime ? toTime : fromTime + 60;
  return [
    { time: fromTime, value: price },
    { time: end, value: price },
  ];
}

function pushLevel(
  overlays: ChartDataPayload['overlays'],
  id: string,
  title: string,
  color: string,
  from: number,
  to: number,
  price: number,
  lineStyle = 0,
) {
  overlays.push({
    id,
    title,
    color,
    lineStyle,
    points: levelSegment(from, to, price),
  });
}

interface ChartInput {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  smcBars?: SmcBarSet;
  sweepBars?: SweepBarSet;
  goldScalpBars?: GoldScalpBarSet;
  goldScalpH1Bars?: GoldScalpH1BarSet;
  goldScalpM5Bars?: GoldScalpM5BarSet;
  mtfTrendBars?: MtfTrendBarSet;
  xauusdMrpcScalpBars?: XauusdMrpcScalpBarSet;
  sweepTimeframe?: number;
  rangeFromSec?: number;
  rangeToSec?: number;
  rangeFromDate?: string;
  rangeToDate?: string;
  d1Bars?: PriceBar[];
}

export function buildChartData(input: ChartInput): ChartDataPayload {
  if ((input.strategyId === 'SMC_GOLD_PRO' || input.strategyId === 'SMC_GOLD_CHALLENGE') && input.smcBars) {
    return buildSmcChartData(input);
  }
  if (input.strategyId === 'LIQUIDITY_SWEEP' && input.sweepBars) {
    return buildSweepChartData({ ...input, sweepBars: input.sweepBars, sweepTimeframe: input.sweepTimeframe ?? input.timeframe });
  }
  if (input.strategyId === 'EMA_200_CROSS') {
    return buildEma200ChartData(input);
  }
  if (
    (input.strategyId === 'GOLD_SCALP' || input.strategyId === 'GOLD_SCALP_2H4' || input.strategyId === 'GOLD_SCALP_SWEEP')
    && input.goldScalpBars
  ) {
    return buildGoldScalpingChartData({ ...input, goldScalpBars: input.goldScalpBars });
  }
  if (input.strategyId === 'GOLD_SCALP_H1' && input.goldScalpH1Bars) {
    return buildGoldScalpingH1ChartData({ ...input, goldScalpH1Bars: input.goldScalpH1Bars });
  }
  if (input.strategyId === 'GOLD_SCALP_M5' && input.goldScalpM5Bars) {
    return buildGoldScalpingM5ChartData({ ...input, goldScalpM5Bars: input.goldScalpM5Bars });
  }
  if (input.strategyId === 'SRR_SCALP') {
    return buildSrrChartData(input);
  }
  if (input.strategyId === 'MSM_SCALP') {
    return buildMsmChartData(input);
  }
  if (input.strategyId === 'SIDEWAYS_BREAKOUT' || input.strategyId === 'SIDEWAYS_BREAKOUT_V2' || input.strategyId === 'SIDEWAYS_BREAKOUT_V3') {
    return buildSidewaysChartData(input);
  }
  if (input.strategyId === 'SILVER_BULLET') {
    return buildSilverBulletChartData(input);
  }
  if (input.strategyId === 'VOLATILITY_BREAKOUT') {
    return buildVolatilityChartData(input);
  }
  if (input.strategyId === 'XAUUSD_SESSION_BREAKOUT') {
    return buildXauusdSessionBreakoutChartData(input);
  }
  if (input.strategyId === 'BREAKOUT_RETEST_FIB') {
    return buildBreakoutRetestFibChartData(input);
  }
  if (isPdFvgStrategyId(input.strategyId)) {
    return buildPdFvgFibVpChartData({ ...input, d1Bars: input.d1Bars });
  }
  if (input.strategyId === PD_MID_SWEEP_ID) {
    return buildPdMidSweepChartData(input);
  }
  if (input.strategyId === ICHIMOKU_ID) {
    return buildIchimokuChartData(input);
  }
  if (input.strategyId === GOLD_EMA_ID) {
    return buildGoldEmaChartData(input);
  }
  if (input.strategyId === FVG_IFVG_ID) {
    return buildFvgChartData(input);
  }
  if (input.strategyId === 'RANGE_TRADING') {
    return buildRangeTradingChartData(input);
  }
  if (input.strategyId === 'SMART_SR_BREAKOUT' && input.mtfTrendBars) {
    return buildSmartSrChartData({ ...input, mtfTrendBars: input.mtfTrendBars });
  }
  if (input.strategyId === 'XAUUSD_MRPC_SCALP' && input.xauusdMrpcScalpBars) {
    const { symbol, timeframe, bars, params } = input;
    const spread = params.maxSpreadPoints ?? 0.35;
    const setups = scanXauusdMrpcScalpSetups(input.xauusdMrpcScalpBars, params, symbol, spread);
    const trades = unifiedChartTrades({ ...input, strategyId: 'XAUUSD_MRPC_SCALP' });
    const markers: ChartMarker[] = setups.slice(-20).map((setup) => ({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: `${setup.side} ${setup.confidence}%`,
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    }));
    const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
    return {
      symbol,
      timeframe,
      strategyId: input.strategyId,
      bars,
      overlays: [],
      rsi: [],
      markers,
      tradeSetups: setups.map((setup) => ({
        time: setup.entryTime,
        side: setup.side,
        entry: setup.entryPrice,
        stopLoss: setup.stopLoss,
        takeProfit1: setup.takeProfit1,
        takeProfit2: setup.takeProfit2,
        takeProfit3: setup.takeProfit3,
      })),
      pnl: {
        totalTrades: trades.length,
        wins: trades.filter((t) => t.points > 0).length,
        losses: trades.filter((t) => t.points <= 0).length,
        winRate: trades.length ? (trades.filter((t) => t.points > 0).length / trades.length) * 100 : 0,
        netPoints,
      },
    };
  }
  if (
    (input.strategyId === 'XAUUSD_MRPC_SWING' || input.strategyId === 'XAUUSD_MRPC_SWING_H4')
    && input.xauusdMrpcScalpBars
  ) {
    const { symbol, timeframe, bars, params } = input;
    const spread = params.maxSpreadPoints ?? 0.35;
    const entryTf = input.strategyId === 'XAUUSD_MRPC_SWING_H4' ? 'H4' : 'H1';
    const setups = scanXauusdMrpcSwingSetups(input.xauusdMrpcScalpBars, params, symbol, spread, undefined, entryTf);
    const trades = unifiedChartTrades({ ...input, strategyId: input.strategyId });
    const markers: ChartMarker[] = setups.slice(-20).map((setup) => ({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: `${setup.side} ${setup.confidence}%`,
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    }));
    const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
    return {
      symbol,
      timeframe,
      strategyId: input.strategyId,
      bars,
      overlays: [],
      rsi: [],
      markers,
      tradeSetups: setups.map((setup) => ({
        time: setup.entryTime,
        side: setup.side,
        entry: setup.entryPrice,
        stopLoss: setup.stopLoss,
        takeProfit1: setup.takeProfit1,
        takeProfit2: setup.takeProfit2,
        takeProfit3: setup.takeProfit3,
      })),
      pnl: {
        totalTrades: trades.length,
        wins: trades.filter((t) => t.points > 0).length,
        losses: trades.filter((t) => t.points <= 0).length,
        winRate: trades.length ? (trades.filter((t) => t.points > 0).length / trades.length) * 100 : 0,
        netPoints,
      },
    };
  }
  const { strategyId, symbol, timeframe, bars, params } = input;
  const closes = bars.map((bar) => bar.close);
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];

  if (strategyId === 'EMA_CROSS') {
    const fastPeriod = Math.max(2, Math.floor(params.fastPeriod ?? 9));
    const slowPeriod = Math.max(fastPeriod + 1, Math.floor(params.slowPeriod ?? 21));
    const fast = emaSeries(closes, fastPeriod);
    const slow = emaSeries(closes, slowPeriod);
    overlays.push(
      {
        id: 'ema-fast',
        title: `EMA ${fastPeriod}`,
        color: '#78d7ae',
        points: bars.map((bar, index) => ({ time: bar.time, value: fast[index] })),
      },
      {
        id: 'ema-slow',
        title: `EMA ${slowPeriod}`,
        color: '#d59a8e',
        points: bars.map((bar, index) => ({ time: bar.time, value: slow[index] })),
      },
    );
  }

  if (strategyId === 'AI_MOMENTUM') {
    const movePercent = params.movePercent ?? 0.05;
    const reference = bars[0]?.close ?? closes[0] ?? 0;
    const upper = bars.map((bar) => ({ time: bar.time, value: reference * (1 + movePercent / 100) }));
    const lower = bars.map((bar) => ({ time: bar.time, value: reference * (1 - movePercent / 100) }));
    const middle = bars.map((bar) => ({ time: bar.time, value: reference }));
    overlays.push(
      { id: 'band-upper', title: 'Upper band', color: '#b6a77d', points: upper },
      { id: 'band-lower', title: 'Lower band', color: '#b6a77d', points: lower },
      { id: 'band-mid', title: 'Reference', color: '#748d7e', points: middle },
    );
  }

  type SetupRow = {
    time: number;
    endTime: number;
    side: 'BUY' | 'SELL';
    entry: number;
    stopLoss: number;
    takeProfit1: number;
    takeProfit2: number;
  };
  const setups: SetupRow[] = [];
  let position: 'BUY' | 'SELL' | null = null;
  const lastBarTime = bars.at(-1)?.time ?? 0;

  for (let i = 1; i < bars.length; i += 1) {
    const signal = barSignal(strategyId, bars, i, params);

    if (position && signal !== 'HOLD' && signal !== position) {
      const open = setups.at(-1);
      if (open) open.endTime = bars[i].time;
      position = null;
    }

    if (!position && (signal === 'BUY' || signal === 'SELL')) {
      position = signal;
      const levels = buildTradeLevels(symbol, signal, bars[i].close, params);
      setups.push({
        time: bars[i].time,
        endTime: lastBarTime,
        side: signal,
        ...levels,
      });
      markers.push({
        time: bars[i].time,
        position: signal === 'BUY' ? 'belowBar' : 'aboveBar',
        shape: signal === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: signal === 'BUY' ? 'Buy' : 'Sell',
        color: signal === 'BUY' ? '#78d7ae' : '#d59a8e',
      });
    }
  }

  const tradeSetups: ChartTradeSetup[] = setups.map((row) => ({
    time: row.time,
    side: row.side,
    entry: row.entry,
    stopLoss: row.stopLoss,
    takeProfit1: row.takeProfit1,
    takeProfit2: row.takeProfit2,
  }));

  setups.forEach((row, index) => {
    const latest = index === setups.length - 1;
    pushLevel(overlays, `trade-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', row.time, row.endTime, row.entry);
    pushLevel(overlays, `trade-${index}-sl`, latest ? 'SL' : '', '#ef5350', row.time, row.endTime, row.stopLoss, 2);
    pushLevel(overlays, `trade-${index}-tp1`, latest ? 'TP 1' : '', '#26a69a', row.time, row.endTime, row.takeProfit1);
    pushLevel(overlays, `trade-${index}-tp2`, latest ? 'TP 2' : '', '#66bb6a', row.time, row.endTime, row.takeProfit2);
  });

  const backtest = runBacktest({ strategyId, symbol, timeframe, bars, params });

  return {
    symbol,
    timeframe,
    strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups,
    showRsi: false,
    pnl: {
      totalTrades: backtest.totalTrades,
      wins: backtest.wins,
      losses: backtest.losses,
      winRate: backtest.winRate,
      netPoints: backtest.netPoints,
    },
  };
}

function buildEma200ChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  rangeFromSec?: number;
  rangeToSec?: number;
  rangeFromDate?: string;
  rangeToDate?: string;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const frameName = timeframe === 15 ? 'M15' as const : 'M5' as const;
  const lines = ema200Lines(bars, params);
  const rangeNote =
    input.rangeFromDate && input.rangeToDate
      ? ` Trades limited to backtest dates ${input.rangeFromDate}–${input.rangeToDate} (IST) so they match the report table.`
      : '';
  const overlays: ChartDataPayload['overlays'] = [
    { id: 'ema-20', title: `EMA ${lines.fastPeriod}`, color: '#78d7ae', points: bars.flatMap((bar, index) => (Number.isFinite(lines.fast[index]) ? [{ time: bar.time, value: lines.fast[index] }] : [])) },
    { id: 'ema-50', title: `EMA ${lines.slowPeriod}`, color: '#d59a8e', points: bars.flatMap((bar, index) => (Number.isFinite(lines.slow[index]) ? [{ time: bar.time, value: lines.slow[index] }] : [])) },
    { id: 'ema-200', title: `EMA ${lines.targetPeriod}`, color: '#f0c36a', points: bars.flatMap((bar, index) => (Number.isFinite(lines.target[index]) ? [{ time: bar.time, value: lines.target[index] }] : [])) },
  ];
  const scanFrom = input.rangeFromSec;
  const allSetups = scanEma200Crosses(bars, params, symbol, frameName, scanFrom);
  const setups =
    input.rangeFromSec !== undefined
    && input.rangeToSec !== undefined
    && input.rangeFromDate
    && input.rangeToDate
      ? allSetups.filter((setup) =>
        setupInBacktestRange(setup.time, input.rangeFromSec!, input.rangeToSec!, input.rangeFromDate!, input.rangeToDate!),
      )
      : allSetups;
  const trades = unifiedChartTrades({
    strategyId: input.strategyId,
    symbol,
    timeframe,
    bars,
    params,
    fromSec: input.rangeFromSec,
  });
  const setupTimes = new Set(setups.map((setup) => setup.time));
  const scopedTrades = trades.filter((trade) => setupTimes.has(trade.entryTime));
  const tradeByEntry = new Map(scopedTrades.map((trade) => [trade.entryTime, trade]));
  const lastTime = bars.at(-1)?.time ?? 0;
  const markers: ChartMarker[] = [];
  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.time);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade ? trade.exitTime : lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.time,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'Buy' : 'Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    if (closed && trade) {
      const targetHit = Math.abs(trade.exitPrice - setup.takeProfit3) <= Math.abs(trade.exitPrice - setup.stopLoss);
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: targetHit ? 'TP' : 'SL',
        color: targetHit ? '#66bb6a' : '#ef5350',
      });
    }
    pushLevel(overlays, `trade-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.time, to, setup.entryPrice);
    pushLevel(overlays, `trade-${index}-sl`, latest ? 'SL 10 pts' : '', '#ef5350', setup.time, to, setup.stopLoss, 2);
    pushLevel(overlays, `trade-${index}-tp1`, latest ? 'TP 1' : '', '#26a69a', setup.time, to, setup.takeProfit1);
    pushLevel(overlays, `trade-${index}-tp2`, latest ? 'TP 2' : '', '#4db6ac', setup.time, to, setup.takeProfit2);
    pushLevel(overlays, `trade-${index}-tp3`, latest ? 'TP 3 · EMA 200' : '', '#66bb6a', setup.time, to, setup.takeProfit3);
  });
  const wins = scopedTrades.filter((trade) => trade.points > 0).length;
  const losses = scopedTrades.filter((trade) => trade.points <= 0).length;
  const netPoints = scopedTrades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.time,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
    })),
    showRsi: false,
    signalNote: `Every backtest trade is on the chart. Arrow is the entry, circle is TP or SL. Lines run from entry to the exit. EMA 200 trades use TP1–TP3 as equal steps to EMA 200.${rangeNote}`,
    pnl: {
      totalTrades: scopedTrades.length,
      wins,
      losses,
      winRate: scopedTrades.length ? (wins / scopedTrades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildGoldScalpingChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  goldScalpBars: GoldScalpBarSet;
}): ChartDataPayload {
  const { symbol, timeframe, params, goldScalpBars } = input;
  const bars = goldScalpBars.h4;
  const scan =
    input.strategyId === 'GOLD_SCALP_SWEEP' ? scanGoldScalpSweepSetups : scanGoldScalpingSetups;
  const setups = scan(bars, goldScalpBars.h1, params, symbol);
  const trades = unifiedChartTrades({
    strategyId: input.strategyId,
    symbol,
    timeframe,
    bars,
    params,
    goldScalpBars,
  });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;

  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    const bodyTop = Math.max(setup.signalOpen, setup.signalClose);
    const bodyBottom = Math.min(setup.signalOpen, setup.signalClose);
    pushLevel(overlays, `gs-${index}-wick-h`, latest ? 'Wick high' : '', '#b0bec5', setup.signalTime, setup.signalTime, setup.signalHigh);
    pushLevel(overlays, `gs-${index}-wick-l`, latest ? 'Wick low' : '', '#b0bec5', setup.signalTime, setup.signalTime, setup.signalLow);
    pushLevel(overlays, `gs-${index}-body-h`, latest ? 'Body top' : '', setup.side === 'BUY' ? '#ef5350' : '#66bb6a', setup.signalTime, setup.signalTime, bodyTop);
    pushLevel(overlays, `gs-${index}-body-l`, latest ? 'Body bot' : '', setup.side === 'BUY' ? '#ef5350' : '#66bb6a', setup.signalTime, setup.signalTime, bodyBottom);
    pushLevel(overlays, `gs-${index}-mid`, latest ? '50% target' : '', '#ffa726', setup.entryTime, to, setup.takeProfit1, 2);
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'Buy' : 'Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `gs-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `gs-${index}-sl`, latest ? 'SL (H1)' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `gs-${index}-tp1`, latest ? 'TP 50%' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    if (closed && trade) {
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: trade.points >= 0 ? 'TP' : 'SL',
        color: trade.points >= 0 ? '#66bb6a' : '#ef5350',
      });
    }
  });

  const wins = trades.filter((trade) => trade.points > 0).length;
  const losses = trades.length - wins;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
    })),
    showRsi: false,
    signalNote: 'H4: red close → buy, green → sell. Entry = next H4 open. TP = 50% of signal candle. SL = last H1 inside signal H4 ± slBufferPoints.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildGoldScalpingH1ChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  goldScalpH1Bars: GoldScalpH1BarSet;
}): ChartDataPayload {
  const { symbol, timeframe, params, goldScalpH1Bars } = input;
  const bars = goldScalpH1Bars.h1;
  const setups = scanGoldScalpingH1Setups(bars, goldScalpH1Bars.m15, params, symbol);
  const trades = unifiedChartTrades({
    strategyId: input.strategyId,
    symbol,
    timeframe,
    bars,
    params,
    goldScalpH1Bars,
  });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;

  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    const bodyTop = Math.max(setup.signalOpen, setup.signalClose);
    const bodyBottom = Math.min(setup.signalOpen, setup.signalClose);
    pushLevel(overlays, `gsh1-${index}-wick-h`, latest ? 'Wick high' : '', '#b0bec5', setup.signalTime, setup.signalTime, setup.signalHigh);
    pushLevel(overlays, `gsh1-${index}-wick-l`, latest ? 'Wick low' : '', '#b0bec5', setup.signalTime, setup.signalTime, setup.signalLow);
    pushLevel(overlays, `gsh1-${index}-body-h`, latest ? 'Body top' : '', setup.side === 'BUY' ? '#ef5350' : '#66bb6a', setup.signalTime, setup.signalTime, bodyTop);
    pushLevel(overlays, `gsh1-${index}-body-l`, latest ? 'Body bot' : '', setup.side === 'BUY' ? '#ef5350' : '#66bb6a', setup.signalTime, setup.signalTime, bodyBottom);
    pushLevel(overlays, `gsh1-${index}-mid`, latest ? '50% target' : '', '#ffa726', setup.entryTime, to, setup.takeProfit1, 2);
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'Buy' : 'Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `gsh1-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `gsh1-${index}-sl`, latest ? 'SL (M15)' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `gsh1-${index}-tp1`, latest ? 'TP 50%' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    if (closed && trade) {
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: trade.points >= 0 ? 'TP' : 'SL',
        color: trade.points >= 0 ? '#66bb6a' : '#ef5350',
      });
    }
  });

  const wins = trades.filter((trade) => trade.points > 0).length;
  const losses = trades.length - wins;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
    })),
    showRsi: false,
    signalNote: 'H1: red close → sell, green close → buy. Entry = next H1 open. TP = 50% of signal candle. SL = last M15 inside signal H1 ± slBufferPoints.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

  function buildGoldScalpingM5ChartData(input: {
    strategyId: StrategyId;
    symbol: string;
    timeframe: number;
    bars: PriceBar[];
    params: StrategyParams;
    goldScalpM5Bars: GoldScalpM5BarSet;
  }): ChartDataPayload {
    const { symbol, timeframe, params, goldScalpM5Bars } = input;
    const bars = goldScalpM5Bars.m5;
    const setups = scanGoldScalpingM5Setups(bars, goldScalpM5Bars.m1, params, symbol);
    const trades = unifiedChartTrades({ ...input, bars, goldScalpM5Bars });
    const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
    const overlays: ChartDataPayload['overlays'] = [];
    const markers: ChartMarker[] = [];
    const lastTime = bars.at(-1)?.time ?? 0;

    setups.forEach((setup, index) => {
      const trade = tradeByEntry.get(setup.entryTime);
      const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
      const endTime = trade?.exitTime ?? lastTime;
      const latest = index === setups.length - 1;
      pushLevel(overlays, `gsm5-${index}-wick-h`, latest ? 'Wick high' : '', '#b0bec5', setup.signalTime, setup.signalTime, setup.signalHigh);
      pushLevel(overlays, `gsm5-${index}-wick-l`, latest ? 'Wick low' : '', '#b0bec5', setup.signalTime, setup.signalTime, setup.signalLow);
      pushLevel(overlays, `gsm5-${index}-mid`, latest ? '50% target' : '', '#ffa726', setup.entryTime, endTime, setup.takeProfit1, 2);
      pushLevel(overlays, `gsm5-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, endTime, setup.entryPrice);
      pushLevel(overlays, `gsm5-${index}-sl`, latest ? 'SL (M1)' : '', '#ef5350', setup.entryTime, endTime, setup.stopLoss, 2);
      pushLevel(overlays, `gsm5-${index}-tp1`, latest ? 'TP 50%' : '', '#26a69a', setup.entryTime, endTime, setup.takeProfit1);
      markers.push({
        time: setup.entryTime,
        position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
        shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: setup.side === 'BUY' ? 'Buy' : 'Sell',
        color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
      });
      if (closed && trade) {
        markers.push({
          time: trade.exitTime,
          position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
          shape: 'circle',
          text: trade.points >= 0 ? 'TP' : 'SL',
          color: trade.points >= 0 ? '#66bb6a' : '#ef5350',
        });
      }
    });

    const wins = trades.filter((trade) => trade.points > 0).length;
    const losses = trades.length - wins;
    const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
    return {
      symbol,
      timeframe,
      strategyId: input.strategyId,
      bars,
      overlays,
      rsi: [],
      markers,
      tradeSetups: setups.map((setup) => ({
        time: setup.entryTime,
        side: setup.side,
        entry: setup.entryPrice,
        stopLoss: setup.stopLoss,
        takeProfit1: setup.takeProfit1,
        takeProfit2: setup.takeProfit2,
        takeProfit3: setup.takeProfit3,
      })),
      showRsi: false,
      signalNote: 'M5: red close → sell, green close → buy. Entry = next M5 open. TP = 50% of signal candle. SL = last M1 inside signal M5 ± slBufferPoints.',
      pnl: {
        totalTrades: trades.length,
        wins,
        losses,
        winRate: trades.length ? (wins / trades.length) * 100 : 0,
        netPoints,
      },
    };
  }

  function buildMsmChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const setups = scanMsmSetups(bars, params, symbol);
  const trades = unifiedChartTrades({ strategyId: input.strategyId, symbol, timeframe, bars, params });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;

  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'Buy' : 'Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `msm-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `msm-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `msm-${index}-tp1`, latest ? 'TP 1' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    pushLevel(overlays, `msm-${index}-rng-h`, latest ? 'Range high' : '', '#9eb0c8', setup.signalTime, to, setup.rangeHigh, 2);
    pushLevel(overlays, `msm-${index}-rng-l`, latest ? 'Range low' : '', '#9eb0c8', setup.signalTime, to, setup.rangeLow, 2);
    if (closed && trade) {
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: trade.points >= 0 ? 'TP' : 'SL',
        color: trade.points >= 0 ? '#66bb6a' : '#ef5350',
      });
    }
  });

  const wins = trades.filter((trade) => trade.points > 0).length;
  const losses = trades.length - wins;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
    })),
    showRsi: false,
    signalNote: 'MSM: confirmed sweep-reclaim + breakout (signal + confirm candle, EMA trend). M1 recommended; London/NY IST.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildSrrChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const setups = scanSrrSetups(bars, params, symbol);
  const trades = unifiedChartTrades({ strategyId: input.strategyId, symbol, timeframe, bars, params });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;

  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'Buy' : 'Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `srr-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `srr-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `srr-${index}-tp1`, latest ? 'TP 1' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    pushLevel(overlays, `srr-${index}-rng-h`, latest ? 'Range high' : '', '#9eb0c8', setup.signalTime, to, setup.rangeHigh, 2);
    pushLevel(overlays, `srr-${index}-rng-l`, latest ? 'Range low' : '', '#9eb0c8', setup.signalTime, to, setup.rangeLow, 2);
    if (closed && trade) {
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: trade.points >= 0 ? 'TP' : 'SL',
        color: trade.points >= 0 ? '#66bb6a' : '#ef5350',
      });
    }
  });

  const wins = trades.filter((trade) => trade.points > 0).length;
  const losses = trades.length - wins;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
    })),
    showRsi: false,
    signalNote: 'SRR: session opening range, then sweep + rejection entries. Best on M5 during London/NY (IST windows in params).',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildSidewaysChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const lines = sidewaysEmaLines(bars, params);
  const overlays: ChartDataPayload['overlays'] = [
    { id: 'ema-9', title: `EMA ${lines.fastPeriod}`, color: '#78d7ae', points: bars.map((bar, index) => ({ time: bar.time, value: lines.fast[index] })) },
    { id: 'ema-15', title: `EMA ${lines.midPeriod}`, color: '#7eb6ff', points: bars.map((bar, index) => ({ time: bar.time, value: lines.mid[index] })) },
    { id: 'ema-200', title: `EMA ${lines.slowPeriod}`, color: '#f0c36a', points: bars.map((bar, index) => ({ time: bar.time, value: lines.slow[index] })) },
  ];
  const activeRange = latestSidewaysRange(bars, params);
  if (activeRange) {
    const end = bars.at(-1)?.time ?? activeRange.toTime;
    pushLevel(overlays, 'sideways-range-high', 'Range high', '#9eb0c8', activeRange.fromTime, end, activeRange.high, 2);
    pushLevel(overlays, 'sideways-range-low', 'Range low', '#9eb0c8', activeRange.fromTime, end, activeRange.low, 2);
  }
  const levelMode = sidewaysLevelMode(input.strategyId);
  const setups = scanSidewaysBreakoutSetups(bars, params, symbol, levelMode);
  const trades = unifiedChartTrades({ strategyId: input.strategyId, symbol, timeframe, bars, params });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;
  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.kind === 'BREAKOUT' ? (setup.side === 'BUY' ? 'BO Buy' : 'BO Sell') : (setup.side === 'BUY' ? 'Buy' : 'Sell'),
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `sw-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `sw-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `sw-${index}-tp`, latest ? 'TP' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    if (closed && trade) {
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: trade.points >= 0 ? 'TP' : 'SL',
        color: trade.points >= 0 ? '#66bb6a' : '#ef5350',
      });
    }
  });
  const wins = trades.filter((trade) => trade.points > 0).length;
  const losses = trades.length - wins;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  const last = setups.at(-1);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: sidewaysRsiPoints(bars, params),
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
    })),
    showRsi: true,
    signalNote: last?.reason ?? (levelMode === 'atr'
      ? 'Sideways + Breakout V3 on M5. Stop is ATR × 2 at the signal candle, clamped from 1 to 30 points. Target is 2R.'
      : levelMode === 'zone'
        ? 'Sideways + Breakout V2 on M5. Stop is beyond the zone with a 0.10 ATR buffer, clamped from 1 to 20 points. Target is 2R.'
        : 'Sideways + Breakout on M5. Range fades while ADX < 20, then breakout retests. Fixed SL 10 / TP 20.'),
    pnl: {
      totalTrades: trades.length,
      wins,
      losses,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildRangeTradingChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const overlays: ChartDataPayload['overlays'] = [];
  const activeRange = latestActiveRange(bars, params);
  if (activeRange) {
    const end = bars.at(-1)?.time ?? activeRange.toTime;
    pushLevel(overlays, 'range-resistance', 'Resistance', '#9eb0c8', activeRange.fromTime, end, activeRange.resistance, 2);
    pushLevel(overlays, 'range-support', 'Support', '#9eb0c8', activeRange.fromTime, end, activeRange.support, 2);
    overlays.push({
      id: 'range-zone-rect',
      title: `Range zone (${activeRange.status})`,
      color: 'rgba(126, 182, 255, 0.15)',
      points: [
        { time: activeRange.fromTime, value: activeRange.resistance },
        { time: end, value: activeRange.resistance },
        { time: end, value: activeRange.support },
        { time: activeRange.fromTime, value: activeRange.support },
      ],
    });
  }
  const setups = scanRangeTradingSetups(bars, params, symbol, 0.35);
  const trades = unifiedChartTrades({ strategyId: input.strategyId, symbol, timeframe, bars, params });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;
  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side,
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `rt-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `rt-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `rt-${index}-tp`, latest ? 'TP' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    if (closed && trade) {
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: trade.points >= 0 ? 'TP' : 'SL',
        color: trade.points >= 0 ? '#66bb6a' : '#ef5350',
      });
    }
  });
  const wins = trades.filter((trade) => trade.points > 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  const last = setups.at(-1);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
    })),
    signalNote: last?.reason ?? 'Range Trading M5 — touch + rejection at boundaries, target opposite side, breakout invalidates zone.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses: trades.length - wins,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildSilverBulletChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const setups = scanSilverBulletSetups(bars, params, symbol);
  const trades = unifiedChartTrades({ strategyId: input.strategyId, symbol, timeframe, bars, params });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;
  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'Buy' : 'Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `sb-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `sb-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `sb-${index}-tp`, latest ? 'TP' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    pushLevel(overlays, `sb-${index}-fvg-h`, latest ? 'FVG' : '', '#7eb6ff', setup.entryTime, to, setup.fvgUpper, 2);
    pushLevel(overlays, `sb-${index}-fvg-l`, latest ? 'FVG' : '', '#7eb6ff', setup.entryTime, to, setup.fvgLower, 2);
  });
  const wins = trades.filter((trade) => trade.points > 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
    })),
    showRsi: false,
    signalNote: setups.at(-1)?.reason ?? 'ICT Silver Bullet. Entries only 6:30–7:30pm IST after a session sweep, structure shift, and FVG retest.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses: trades.length - wins,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildSmartSrChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  mtfTrendBars: MtfTrendBarSet;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params, mtfTrendBars } = input;
  const setups = scanSmartSrBreakoutSetups(mtfTrendBars, params, symbol, timeframe);
  const trades = unifiedChartTrades({
    strategyId: input.strategyId,
    symbol,
    timeframe,
    bars,
    params,
    mtfTrendBars,
  });
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const to = bars.at(-1)?.time ?? 0;
  setups.forEach((setup, index) => {
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'BUY' : 'SELL',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `sr-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `sr-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `sr-${index}-tp1`, latest ? 'TP1 S/R' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    pushLevel(overlays, `sr-${index}-res`, latest ? 'Resistance' : '', '#ef5350', setup.entryTime, to, setup.resistance, 2);
    pushLevel(overlays, `sr-${index}-sup`, latest ? 'Support' : '', '#78d7ae', setup.entryTime, to, setup.support, 2);
  });
  const wins = trades.filter((trade) => trade.points > 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
    })),
    showRsi: false,
    signalNote:
      setups.at(-1)?.reason
      ?? 'XAUUSD Smart S/R Breakout: 4H+1H+15M pivots, breakout of prior nearest level. Default chart M15.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses: trades.length - wins,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

/** PDH, 50% and PDL of the last days, every trade with its levels, and the strategy's own P&L. */
function buildPdMidSweepChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  d1Bars?: PriceBar[];
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const closed = closedPdMidSweepBars(bars);
  const scan = scanPdMidSweep(closed, params, symbol, input.d1Bars ?? []);
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;
  const days = scan.levels.slice(-5);
  days.forEach((day, index) => {
    const latest = index === days.length - 1;
    const to = latest ? Math.max(day.toTime, lastTime) : day.toTime;
    pushLevel(overlays, `pdm-${day.dayKey}-pdh`, latest ? 'PDH' : '', '#ef5350', day.fromTime, to, day.pdh);
    pushLevel(overlays, `pdm-${day.dayKey}-mid`, latest ? '50%' : '', '#ffeb3b', day.fromTime, to, day.mid, 2);
    pushLevel(overlays, `pdm-${day.dayKey}-pdl`, latest ? 'PDL' : '', '#26a69a', day.fromTime, to, day.pdl);
  });
  const trades = scan.trades;
  const shown = trades.slice(-20);
  shown.forEach((trade, index) => {
    const latest = index === shown.length - 1;
    const to = trade.exit === 'OPEN' ? lastTime : trade.exitTime;
    markers.push({
      time: trade.time,
      position: trade.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: trade.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: `${trade.side} sweep`,
      color: trade.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    if (trade.exit !== 'OPEN') {
      markers.push({
        time: trade.exitTime,
        position: trade.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: trade.exit === 'TARGET_2' ? 'TP2' : trade.exit === 'BREAKEVEN' ? 'TP1 · BE' : 'SL',
        color: trade.points > 0 ? '#66bb6a' : '#ef5350',
      });
    }
    pushLevel(overlays, `pdm-t${index}-entry`, latest ? 'Entry' : '', '#ffffff', trade.time, to, trade.entry);
    pushLevel(overlays, `pdm-t${index}-sl`, latest ? 'SL' : '', '#ef5350', trade.time, to, trade.stopLoss, 2);
  });
  const done = trades.filter((trade) => trade.exit !== 'OPEN');
  const wins = done.filter((trade) => trade.points > 0).length;
  const today = scan.levels.at(-1);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: trades.map((trade) => ({
      time: trade.time,
      side: trade.side,
      entry: trade.entry,
      stopLoss: trade.stopLoss,
      takeProfit1: trade.tp1,
      takeProfit2: trade.tp2,
    })),
    showRsi: false,
    signalNote: today
      ? `PDH ${today.pdh} · 50% ${today.mid} · PDL ${today.pdl}. ${trades.at(-1)?.reason ?? 'No sweep yet.'}`
      : 'Waiting for a completed previous trading day (broker D1).',
    pnl: {
      totalTrades: done.length,
      wins,
      losses: done.length - wins,
      winRate: done.length ? (wins / done.length) * 100 : 0,
      netPoints: Math.round(done.reduce((sum, trade) => sum + trade.points, 0) * 100) / 100,
    },
  };
}

/** The FVG of every trade, its entry, SL and targets, and the strategy's own P&L. */
function buildFvgChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const { trades, pending } = scanFvg(closedFvgBars(bars), params, symbol);
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const boxes: ChartBox[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;
  const box = (id: string, zone: { startTime: number; lower: number; upper: number }, buy: boolean, toTime: number, label: string) => boxes.push({
    id, fromTime: zone.startTime, toTime, top: zone.upper, bottom: zone.lower, label,
    fill: buy ? 'rgba(38,166,154,0.18)' : 'rgba(239,83,80,0.18)', border: buy ? '#26a69a' : '#ef5350',
  });
  const shown = trades.slice(-20);
  shown.forEach((trade, index) => {
    const latest = index === shown.length - 1;
    const buy = trade.side === 'BUY';
    const label = trade.kind === 'IFVG' ? 'IFVG' : trade.kind === 'BREAKAWAY' ? 'FVG breakaway' : 'FVG pullback';
    const to = trade.exit === 'OPEN' ? lastTime : trade.exitTime;
    box(`fvg-t${index}`, trade.zone, buy, trade.time, trade.kind === 'IFVG' ? 'IFVG' : 'FVG');
    markers.push({
      time: trade.time, position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown', text: `${trade.side} ${label}`,
      color: buy ? '#78d7ae' : '#d59a8e',
    });
    if (trade.exit !== 'OPEN') {
      markers.push({
        time: trade.exitTime, position: buy ? 'aboveBar' : 'belowBar', shape: 'circle',
        text: trade.exit === 'TARGET' ? `TP${trade.targetsHit.filter(Boolean).length}` : 'SL', color: trade.points > 0 ? '#66bb6a' : '#ef5350',
      });
    }
    pushLevel(overlays, `fvg-t${index}-entry`, latest ? 'Entry' : '', '#ffffff', trade.time, to, trade.entry);
    pushLevel(overlays, `fvg-t${index}-sl`, latest ? 'SL' : '', '#ef5350', trade.time, to, trade.stopLoss, 2);
    if (latest) {
      [trade.tp1, trade.tp2, trade.tp3].forEach((target, n) => pushLevel(overlays, `fvg-t${index}-tp${n + 1}`, `TP${n + 1}`, '#66bb6a', trade.time, to, target, 2));
    }
  });
  if (pending) {
    const { signal } = pending;
    box('fvg-pending', signal.zone, signal.side === 'BUY', lastTime, 'FVG');
    pushLevel(overlays, 'fvg-pending-entry', `${signal.side} on break`, '#ffeb3b', signal.time, lastTime, pending.entry, 2);
  }
  const done = trades.filter((trade) => trade.exit !== 'OPEN');
  const wins = done.filter((trade) => trade.points > 0).length;
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    boxes,
    rsi: [],
    markers: markers.sort((a, b) => a.time - b.time),
    tradeSetups: trades.map((trade) => ({
      time: trade.time, side: trade.side, entry: trade.entry, stopLoss: trade.stopLoss,
      takeProfit1: trade.tp1, takeProfit2: trade.tp2, takeProfit3: trade.tp3,
    })),
    showRsi: false,
    signalNote: pending
      ? `${pending.signal.side} breakaway waits for the break of ${pending.entry} (SL ${pending.stopLoss}, TP2 ${pending.tp2}).`
      : trades.at(-1)?.reason ?? 'No FVG setup yet.',
    pnl: {
      totalTrades: done.length,
      wins,
      losses: done.length - wins,
      winRate: done.length ? (wins / done.length) * 100 : 0,
      netPoints: Math.round(done.reduce((sum, trade) => sum + trade.points, 0) * 100) / 100,
    },
  };
}

/** The Ichimoku lines (cloud drawn ahead of price), every trade with its exit, and the strategy's own P&L. */
function buildIchimokuChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const closed = closedIchimokuBars(bars);
  const { trades, lines, note } = scanIchimoku(closed, params);
  const px = (value: number) => roundIchimokuPrice(symbol, value);
  const points = (values: number[], timeAt = (i: number) => closed[i].time): ChartLinePoint[] =>
    values.flatMap((value, i) => (Number.isFinite(value) ? [{ time: timeAt(i), value: px(value) }] : []));
  const period = mt5PeriodSeconds(timeframe);
  const cloud = (drawn: number[], ahead: number[]) => [
    ...points(drawn),
    ...(lines.shift ? points(ahead.slice(-lines.shift), (i) => closed[closed.length - 1].time + (i + 1) * period) : []),
  ];
  const overlays: ChartDataPayload['overlays'] = [
    { id: 'ichi-conversion', title: 'Conversion', color: '#2962ff', points: points(lines.conversion) },
    { id: 'ichi-base', title: 'Base', color: '#b71c1c', points: points(lines.base) },
    { id: 'ichi-a', title: 'Cloud A', color: '#66bb6a', points: cloud(lines.cloudA, lines.aheadA) },
    { id: 'ichi-b', title: 'Cloud B', color: '#ef9a9a', points: cloud(lines.cloudB, lines.aheadB) },
    {
      id: 'ichi-lagging', title: 'Lagging', color: '#9e9e9e',
      points: closed.slice(lines.shift).map((bar, i) => ({ time: closed[i].time, value: bar.close })),
    },
  ];
  return crossChart(input, overlays, trades, note);
}

/** EMA 40, EMA 75, every trade with its exit, and the strategy's own P&L. */
function buildGoldEmaChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const closed = closedIchimokuBars(input.bars);
  const { trades, lines, note } = scanGoldEma(closed, input.params);
  const line = (values: number[]) => values.map((value, i) => ({ time: closed[i].time, value: roundIchimokuPrice(input.symbol, value) }))
    .slice(GOLD_EMA_SLOW);
  return crossChart(input, [
    { id: 'gold-ema-fast', title: `EMA ${GOLD_EMA_FAST}`, color: '#2962ff', points: line(lines.fast) },
    { id: 'gold-ema-slow', title: `EMA ${GOLD_EMA_SLOW}`, color: '#ffb74d', points: line(lines.slow) },
  ], trades, note);
}

/** Chart of a strategy that enters and exits at a cross: arrows, exits, the latest entry and SL, and its P&L. */
function crossChart(
  input: { strategyId: StrategyId; symbol: string; timeframe: number; bars: PriceBar[] },
  overlays: ChartDataPayload['overlays'],
  trades: Array<IchimokuTrade | GoldEmaTrade>,
  note: string,
): ChartDataPayload {
  const { symbol, timeframe, bars } = input;
  const px = (value: number) => roundIchimokuPrice(symbol, value);
  const markers: ChartMarker[] = trades.slice(-20).flatMap((trade): ChartMarker[] => {
    const buy = trade.side === 'BUY';
    const stopped = trade.exitReason === 'STOP_LOSS';
    return [
      {
        time: trade.time, position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown',
        text: trade.side, color: buy ? '#78d7ae' : '#d59a8e',
      },
      ...(trade.open ? [] : [{
        time: trade.exitTime, position: buy ? 'aboveBar' : 'belowBar', shape: 'circle', text: stopped ? 'SL' : 'Exit',
        color: stopped ? '#ef5350' : '#ffb74d',
      } satisfies ChartMarker]),
    ];
  }).sort((a, b) => a.time - b.time);
  const latest = trades.at(-1);
  if (latest) {
    const to = latest.open ? bars.at(-1)?.time ?? latest.exitTime : latest.exitTime;
    pushLevel(overlays, 'cross-entry', 'Entry', '#ffffff', latest.time, to, px(latest.entry));
    pushLevel(overlays, 'cross-sl', 'SL', '#ef5350', latest.time, to, px(latest.stopLoss), 2);
  }
  const done = trades.filter((trade) => !trade.open);
  const wins = done.filter((trade) => trade.points > 0).length;
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    // No fixed targets: the entry, SL and exit above are the whole setup.
    tradeSetups: [],
    showRsi: false,
    signalNote: note,
    pnl: {
      totalTrades: done.length,
      wins,
      losses: done.length - wins,
      winRate: done.length ? (wins / done.length) * 100 : 0,
      netPoints: px(done.reduce((sum, trade) => sum + trade.points, 0)),
    },
  };
}

function buildXauusdSessionBreakoutChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const setups = scanXauusdSessionBreakoutSetups(bars, params, symbol);
  const trades = unifiedChartTrades({ strategyId: input.strategyId, symbol, timeframe, bars, params });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;
  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: `${setup.side} ${setup.session === 'morning' ? 'AM' : 'PM'}`,
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `xsbo-${index}-rh`, latest ? 'Session H' : '', '#42a5f5', setup.rangeTime, to, setup.rangeHigh, 2);
    pushLevel(overlays, `xsbo-${index}-rl`, latest ? 'Session L' : '', '#42a5f5', setup.rangeTime, to, setup.rangeLow, 2);
    pushLevel(overlays, `xsbo-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `xsbo-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    pushLevel(overlays, `xsbo-${index}-tp1`, latest ? 'TP1' : '', '#26a69a', setup.entryTime, to, setup.takeProfit1);
    pushLevel(overlays, `xsbo-${index}-tp2`, latest ? 'TP2' : '', '#66bb6a', setup.entryTime, to, setup.takeProfit2);
    pushLevel(overlays, `xsbo-${index}-tp3`, latest ? 'TP3' : '', '#81c784', setup.entryTime, to, setup.takeProfit3);
  });
  const wins = trades.filter((trade) => trade.points > 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
    })),
    showRsi: false,
    signalNote: setups.at(-1)?.reason
      ?? 'M15 session boxes (IST). Nov–Mar 03:30 & 12:30; Apr–Oct 02:30 & 11:30. Break high/low; SL max 10 price pts; TP 100/150/200 pips.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses: trades.length - wins,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildVolatilityChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const period = Math.max(5, Math.floor(params.donchianPeriod ?? 20));
  const channel = donchianLines(bars, period);
  const overlays: ChartDataPayload['overlays'] = [
    {
      id: 'donchian-upper',
      title: `Donchian ${period} high`,
      color: '#d59a8e',
      points: bars.flatMap((bar, index) => (channel.upper[index] == null ? [] : [{ time: bar.time, value: channel.upper[index] as number }])),
    },
    {
      id: 'donchian-lower',
      title: `Donchian ${period} low`,
      color: '#78d7ae',
      points: bars.flatMap((bar, index) => (channel.lower[index] == null ? [] : [{ time: bar.time, value: channel.lower[index] as number }])),
    },
  ];
  const setups = scanVolatilityBreakoutSetups(bars, params, symbol);
  const trades = unifiedChartTrades({ strategyId: input.strategyId, symbol, timeframe, bars, params });
  const markers: ChartMarker[] = [];
  setups.forEach((setup, index) => {
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'Buy' : 'Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `vol-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, setup.trailExitTime, setup.entryPrice);
    pushLevel(overlays, `vol-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, setup.trailExitTime, setup.stopLoss, 2);
    pushLevel(overlays, `vol-${index}-tp`, latest ? '2R' : '', '#26a69a', setup.entryTime, setup.trailExitTime, setup.takeProfit1);
    const points = setup.side === 'BUY' ? setup.trailExitPrice - setup.entryPrice : setup.entryPrice - setup.trailExitPrice;
    markers.push({
      time: setup.trailExitTime,
      position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
      shape: 'circle',
      text: points >= 0 ? 'Trail' : 'SL',
      color: points >= 0 ? '#66bb6a' : '#ef5350',
    });
  });
  const wins = trades.filter((trade) => trade.points > 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.trailExitPrice,
    })),
    showRsi: false,
    signalNote: setups.at(-1)?.reason ?? 'Volatility breakout. Close outside the 20-candle Donchian channel with ATR above its 5-candle average. Stop 1.5 ATR, trail 2 ATR.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses: trades.length - wins,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildBreakoutRetestFibChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
}): ChartDataPayload {
  const { symbol, timeframe, bars, params } = input;
  const overlays: ChartDataPayload['overlays'] = [];
  const activeRange = latestBreakoutRetestRange(bars, params);
  if (activeRange) {
    const end = bars.at(-1)?.time ?? activeRange.toTime;
    pushLevel(overlays, 'brf-range-high', 'Range high', '#9eb0c8', activeRange.fromTime, end, activeRange.high, 2);
    pushLevel(overlays, 'brf-range-low', 'Range low', '#9eb0c8', activeRange.fromTime, end, activeRange.low, 2);
  }
  const setups = scanBreakoutRetestFibSetups(bars, params, symbol);
  const fibDrawing = resolveChartFibDrawing(bars, params, setups);
  const trades = unifiedChartTrades({ strategyId: input.strategyId, symbol, timeframe, bars, params });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;
  if (fibDrawing) {
    markers.push({
      time: fibDrawing.anchorTime,
      position: fibDrawing.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: fibDrawing.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: 'Breakout',
      color: '#ffa726',
    });
  }
  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.entryTime);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.entryTime,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'BO Buy' : 'BO Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    pushLevel(overlays, `brf-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.entryTime, to, setup.entryPrice);
    pushLevel(overlays, `brf-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.entryTime, to, setup.stopLoss, 2);
    if (latest) {
      pushLevel(overlays, `brf-${index}-tp1`, 'TP 38.2%', '#26a69a', setup.entryTime, to, setup.takeProfit1);
      pushLevel(overlays, `brf-${index}-tp2`, 'TP 61.8%', '#42a5f5', setup.entryTime, to, setup.takeProfit2);
      pushLevel(overlays, `brf-${index}-tp3`, 'TP 100%', '#7e57c2', setup.entryTime, to, setup.takeProfit3);
    }
    if (closed && trade) {
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: trade.points >= 0 ? 'TP' : 'SL',
        color: trade.points >= 0 ? '#66bb6a' : '#ef5350',
      });
    }
  });
  const wins = trades.filter((trade) => trade.points > 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  const last = setups.at(-1);
  return {
    symbol,
    timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.entryTime,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
    })),
    showRsi: false,
    fibDrawing: fibDrawing ?? undefined,
    signalNote: last?.reason ?? 'M15 breakout + retest. Fib from range to last resistance/support. SL 10 pts.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses: trades.length - wins,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildPdFvgFibVpChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  d1Bars?: PriceBar[];
}): ChartDataPayload {
  return buildPdSweepFvgChartData(input);
}

function buildSweepChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  sweepBars: SweepBarSet;
  sweepTimeframe: number;
}): ChartDataPayload {
  const mode = resolveLiquiditySweepMode(input.sweepTimeframe);
  const fromSet = sweepBarsForMode(input.sweepBars, mode);
  const bars = input.bars.length ? input.bars : fromSet;
  const exits = SWEEP_STRATEGY_EXITS[mode];
  const setups = scanLiquiditySweepSetups(input.sweepBars, input.params, input.symbol, mode);
  const trades = unifiedChartTrades({
    strategyId: input.strategyId,
    symbol: input.symbol,
    timeframe: input.timeframe,
    bars,
    params: input.params,
    sweepBars: input.sweepBars,
  });
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;

  setups.forEach((setup, index) => {
    const trade = tradeByEntry.get(setup.time);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade ? trade.exitTime : lastTime;
    const latest = index === setups.length - 1;
    markers.push({
      time: setup.time,
      position: setup.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: setup.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: setup.side === 'BUY' ? 'Buy' : 'Sell',
      color: setup.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    if (closed && trade) {
      const targetHit = Math.abs(trade.exitPrice - setup.takeProfit2) <= Math.abs(trade.exitPrice - setup.stopLoss);
      markers.push({
        time: trade.exitTime,
        position: setup.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: targetHit ? 'TP' : 'SL',
        color: targetHit ? '#66bb6a' : '#ef5350',
      });
    }
    pushLevel(overlays, `trade-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', setup.time, to, setup.entryPrice);
    pushLevel(overlays, `trade-${index}-sl`, latest ? 'SL' : '', '#ef5350', setup.time, to, setup.stopLoss, 2);
    pushLevel(overlays, `trade-${index}-tp1`, latest ? 'TP1' : '', '#26a69a', setup.time, to, setup.takeProfit1);
    pushLevel(overlays, `trade-${index}-tp2`, latest ? 'TP2' : '', '#66bb6a', setup.time, to, setup.takeProfit2);
    pushLevel(
      overlays,
      `trade-${index}-sweep-level`,
      latest ? 'Sweep' : '',
      '#c4b07a',
      setup.time,
      to,
      setup.sweep.level,
      2,
    );
  });

  const wins = trades.filter((trade) => trade.points > 0).length;
  const losses = trades.filter((trade) => trade.points <= 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    symbol: input.symbol,
    timeframe: input.timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups.map((setup) => ({
      time: setup.time,
      side: setup.side,
      entry: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
    })),
    showRsi: false,
    signalNote: `${mode} liquidity sweep. SL beyond the wick. Strategy TP1 ${exits.tp1} / TP2 ${exits.tp2} pts. Gold line is the swept level.`,
    pnl: {
      totalTrades: trades.length,
      wins,
      losses,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function buildSmcChartData(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  smcBars?: SmcBarSet;
}): ChartDataPayload {
  const bars = input.bars;
  const scan = scanSmcGold(input.smcBars ?? { m5: bars, m15: [], h1: [], h4: [] }, input.params);
  const overlays: ChartDataPayload['overlays'] = [];
  const markers: ChartMarker[] = [];
  const lastTime = bars.at(-1)?.time ?? 0;

  if (scan.equilibrium && bars.length > 1) {
    const span = zoneSpan(scan.equilibrium.confirmTime, bars, lastTime);
    overlays.push(
      { id: 'smc-eq', title: 'Equilibrium', color: '#d7c27a', lineStyle: 2, points: levelSegment(span.from, span.to, scan.equilibrium.mid) },
      { id: 'smc-premium', title: 'Premium', color: '#d59a8e', lineStyle: 2, points: levelSegment(span.from, span.to, scan.equilibrium.high) },
      { id: 'smc-discount', title: 'Discount', color: '#78d7ae', lineStyle: 2, points: levelSegment(span.from, span.to, scan.equilibrium.low) },
    );
  }

  for (const block of scan.orderBlocks.slice(-6)) {
    const span = zoneSpan(block.confirmTime, bars, lastTime);
    overlays.push(
      { id: `${block.id}-high`, title: block.direction === 'BULL' ? 'Bullish OB' : 'Bearish OB', color: block.direction === 'BULL' ? '#3d8f78' : '#a86a62', points: levelSegment(span.from, span.to, block.upper) },
      { id: `${block.id}-low`, title: block.direction === 'BULL' ? 'Bullish OB' : 'Bearish OB', color: block.direction === 'BULL' ? '#3d8f78' : '#a86a62', points: levelSegment(span.from, span.to, block.lower) },
    );
  }

  for (const gap of scan.fvgs.slice(-8)) {
    const span = zoneSpan(gap.confirmTime, bars, lastTime);
    overlays.push(
      { id: `${gap.id}-high`, title: gap.direction === 'BULL' ? 'Bullish FVG' : 'Bearish FVG', color: gap.direction === 'BULL' ? '#7eb6ff' : '#e0a36a', points: levelSegment(span.from, span.to, gap.upper) },
      { id: `${gap.id}-low`, title: gap.direction === 'BULL' ? 'Bullish FVG' : 'Bearish FVG', color: gap.direction === 'BULL' ? '#7eb6ff' : '#e0a36a', points: levelSegment(span.from, span.to, gap.lower) },
    );
  }

  for (const event of scan.events.m15.slice(-8)) {
    const time = snapBarTime(event.confirmTime, bars);
    if (time === undefined) continue;
    markers.push({
      time,
      position: event.direction === 'BULL' ? 'belowBar' : 'aboveBar',
      shape: 'circle',
      text: `${event.kind} ${event.direction === 'BULL' ? 'up' : 'down'}`,
      color: '#9eb0c8',
    });
  }

  for (const sweep of scan.sweeps.slice(-6)) {
    const time = snapBarTime(sweep.confirmTime, bars);
    if (time === undefined) continue;
    markers.push({
      time,
      position: sweep.direction === 'SELL_SIDE' ? 'belowBar' : 'aboveBar',
      shape: 'circle',
      text: sweep.direction === 'SELL_SIDE' ? 'SSL sweep' : 'BSL sweep',
      color: '#c4b07a',
    });
  }

  const trades = input.smcBars
    ? unifiedChartTrades({
      strategyId: input.strategyId,
      symbol: input.symbol,
      timeframe: input.timeframe,
      bars: input.smcBars.m15.length ? input.smcBars.m15 : bars,
      params: input.params,
      smcBars: input.smcBars,
    })
    : [];
  const tradeByEntry = new Map(trades.map((trade) => [trade.entryTime, trade]));
  const setups: ChartTradeSetup[] = [];
  scan.signals.forEach((signal, index) => {
    const time = snapBarTime(signal.confirmTime, bars) ?? signal.entryTime;
    const trade = tradeByEntry.get(signal.entryTime);
    const closed = Boolean(trade && trade.exitPrice !== trade.entryPrice);
    const to = trade?.exitTime ?? lastTime;
    const latest = index === scan.signals.length - 1;
    markers.push({
      time,
      position: signal.side === 'BUY' ? 'belowBar' : 'aboveBar',
      shape: signal.side === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: signal.side === 'BUY' ? 'Buy' : 'Sell',
      color: signal.side === 'BUY' ? '#78d7ae' : '#d59a8e',
    });
    if (closed && trade) {
      const targetHit = Math.abs(trade.exitPrice - signal.takeProfit) <= Math.abs(trade.exitPrice - signal.stopLoss);
      markers.push({
        time: trade.exitTime,
        position: signal.side === 'BUY' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        text: targetHit ? 'TP' : 'SL',
        color: targetHit ? '#66bb6a' : '#ef5350',
      });
    }
    const slPts = Math.abs(signal.entryPrice - signal.stopLoss);
    const tp1Pts = Math.abs(signal.takeProfit1 - signal.entryPrice);
    const tp2Pts = Math.abs(signal.takeProfit - signal.entryPrice);
    pushLevel(overlays, `trade-${index}-entry`, latest ? 'Entry' : '', '#ffeb3b', time, to, signal.entryPrice);
    pushLevel(overlays, `trade-${index}-sl`, latest ? `SL ${slPts} pts` : '', '#ef5350', time, to, signal.stopLoss, 2);
    pushLevel(overlays, `trade-${index}-tp1`, latest ? `TP1 ${tp1Pts} pts` : '', '#26a69a', time, to, signal.takeProfit1);
    pushLevel(overlays, `trade-${index}-tp2`, latest ? `TP2 ${tp2Pts} pts` : '', '#66bb6a', time, to, signal.takeProfit);
    setups.push({
      time,
      side: signal.side,
      entry: signal.entryPrice,
      stopLoss: signal.stopLoss,
      takeProfit1: signal.takeProfit1,
      takeProfit2: signal.takeProfit,
    });
  });
  const wins = trades.filter((trade) => trade.points > 0).length;
  const losses = trades.filter((trade) => trade.points <= 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);

  return {
    symbol: input.symbol,
    timeframe: input.timeframe,
    strategyId: input.strategyId,
    bars,
    overlays,
    rsi: [],
    markers,
    tradeSetups: setups,
    showRsi: false,
    signalNote: scan.signals.at(-1)?.reason ?? 'No confirmed SMC Gold setup on the loaded M15 history. Zones show the latest structure that did form.',
    pnl: {
      totalTrades: trades.length,
      wins,
      losses,
      winRate: trades.length ? (wins / trades.length) * 100 : 0,
      netPoints,
    },
  };
}

function snapBarTime(time: number, bars: PriceBar[]): number | undefined {
  let found: number | undefined;
  for (const bar of bars) {
    if (bar.time <= time) found = bar.time;
    else break;
  }
  return found;
}

function zoneSpan(time: number, bars: PriceBar[], lastTime: number) {
  const from = snapBarTime(time, bars) ?? bars[0]?.time ?? time;
  return { from, to: Math.max(from, lastTime) };
}
