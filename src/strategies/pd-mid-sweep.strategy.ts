/**
 * PDH_PDL_MID_SWEEP — "PDH/PDL 50% Sweep" (XAUUSD, M15).
 * Previous day high (PDH), low (PDL) and their 50% level, from the broker D1 candle (short Sunday candle skipped).
 * SELL: an M15 candle that opens above the 50% level, takes the PDH with its wick and closes back below the PDH
 * (still above the 50%). BUY: the mirror at the PDL. Entry at that candle's close.
 * SL 10 points from the entry, TP1 = the 50% level (half closed there, SL moves to the entry), TP2 = the opposite
 * level (PDL for a SELL, PDH for a BUY). One trade at a time; no daily limit.
 * Backtest, chart, forward test, alerts and auto trade all use this scan.
 */
import { buildTradingDays, resolvePreviousDayLevels } from '../liquidity-sweep-fvg/core/previous-day-levels';
import { nowOnBarClock } from './bar-time.util';
import { priceDigits } from './chart-trade-levels.util';
import { brokerServerOffsetSec, PD_FVG_SIGNAL_TF_SEC } from './pd-fvg-fib-vp.strategy';
import { completedBars } from './smc/smc-detect';
import { PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export const PD_MID_SWEEP_ID = 'PDH_PDL_MID_SWEEP';

export interface PdMidSweepSettings {
  stopLossPoints: number;
  dayMode: 'BROKER' | 'IST';
  skipShortDays: boolean;
  minTradingDayHours: number;
}

export function resolvePdMidSweepSettings(params: StrategyParams | Record<string, number | undefined>): PdMidSweepSettings {
  const read = (key: string, fallback: number) => {
    const value = (params as Record<string, unknown>)[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    stopLossPoints: Math.max(0.1, read('stopLossPoints', 10)),
    dayMode: read('pdDayMode', 0) === 1 ? 'IST' : 'BROKER',
    skipShortDays: read('skipShortDays', 1) >= 1,
    minTradingDayHours: Math.max(0, read('minTradingDayHours', 6)),
  };
}

export type PdMidSweepExit = 'STOP_LOSS' | 'BREAKEVEN' | 'TARGET_2' | 'OPEN';

export interface PdMidSweepTrade {
  side: 'BUY' | 'SELL';
  /** Open time of the sweep candle; the entry is at its close. */
  time: number;
  dayKey: string;
  pdh: number;
  pdl: number;
  mid: number;
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  exit: PdMidSweepExit;
  exitPrice: number;
  exitTime: number;
  tp1Hit: boolean;
  /** Half at TP1, half at the final exit (−SL distance when the stop comes first). */
  points: number;
  maxFavorablePrice: number;
  maxFavorablePoints: number;
  reason: string;
}

export interface PdMidSweepDayLevels {
  dayKey: string;
  fromTime: number;
  toTime: number;
  pdh: number;
  pdl: number;
  mid: number;
}

export interface PdMidSweepScan {
  trades: PdMidSweepTrade[];
  levels: PdMidSweepDayLevels[];
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Follows one trade from the candle after the entry: SL, then TP1 (half, SL to entry), then TP2 or the entry. */
function followTrade(
  bars: PriceBar[],
  start: number,
  side: 'BUY' | 'SELL',
  entry: number,
  stopLoss: number,
  tp1: number,
  tp2: number,
): Pick<PdMidSweepTrade, 'exit' | 'exitPrice' | 'exitTime' | 'tp1Hit' | 'points' | 'maxFavorablePrice' | 'maxFavorablePoints'> & { exitIndex: number } {
  const buy = side === 'BUY';
  const gain = (price: number) => (buy ? price - entry : entry - price);
  const half = gain(tp1) / 2;
  let tp1Hit = false;
  let best = entry;
  for (let j = start; j < bars.length; j += 1) {
    const bar = bars[j];
    const favorable = buy ? bar.high : bar.low;
    const adverse = buy ? bar.low : bar.high;
    const reached = (level: number) => (buy ? favorable >= level : favorable <= level);
    const against = (level: number) => (buy ? adverse <= level : adverse >= level);
    if (!tp1Hit) {
      // A candle that touches both the stop and TP1 counts as the stop (the safer reading).
      if (against(stopLoss)) {
        return {
          exit: 'STOP_LOSS', exitPrice: stopLoss, exitTime: bar.time, exitIndex: j, tp1Hit: false,
          points: round2(gain(stopLoss)), maxFavorablePrice: best, maxFavorablePoints: round2(gain(best)),
        };
      }
      if (gain(favorable) > gain(best)) best = favorable;
      if (!reached(tp1)) continue;
      tp1Hit = true;
      if (reached(tp2)) {
        return {
          exit: 'TARGET_2', exitPrice: tp2, exitTime: bar.time, exitIndex: j, tp1Hit: true,
          points: round2(half + gain(tp2) / 2), maxFavorablePrice: best, maxFavorablePoints: round2(gain(best)),
        };
      }
      continue;
    }
    // After TP1 the rest is stopped at the entry; a candle touching both counts as the entry.
    if (against(entry)) {
      return {
        exit: 'BREAKEVEN', exitPrice: entry, exitTime: bar.time, exitIndex: j, tp1Hit: true,
        points: round2(half), maxFavorablePrice: best, maxFavorablePoints: round2(gain(best)),
      };
    }
    if (gain(favorable) > gain(best)) best = favorable;
    if (reached(tp2)) {
      return {
        exit: 'TARGET_2', exitPrice: tp2, exitTime: bar.time, exitIndex: j, tp1Hit: true,
        points: round2(half + gain(tp2) / 2), maxFavorablePrice: best, maxFavorablePoints: round2(gain(best)),
      };
    }
  }
  const last = bars[bars.length - 1];
  const exitPrice = last?.close ?? entry;
  return {
    exit: 'OPEN', exitPrice, exitTime: last?.time ?? 0, exitIndex: bars.length, tp1Hit,
    points: round2(tp1Hit ? half + gain(exitPrice) / 2 : gain(exitPrice)),
    maxFavorablePrice: best, maxFavorablePoints: round2(gain(best)),
  };
}

/**
 * Scans closed M15 candles. `d1Bars` gives the broker day boundaries and the previous day's range.
 * A new setup is taken only after the previous trade has closed.
 */
export function scanPdMidSweep(
  bars: PriceBar[],
  paramsInput: StrategyParams | Record<string, number | undefined>,
  symbol = 'XAUUSD',
  d1Bars: PriceBar[] = [],
  options: { nowSec?: number; periodSec?: number } = {},
): PdMidSweepScan {
  const periodSec = options.periodSec ?? PD_FVG_SIGNAL_TF_SEC;
  const settings = resolvePdMidSweepSettings(paramsInput);
  const { days, dayIndexByBar } = buildTradingDays(bars, d1Bars, settings, periodSec, options.nowSec);
  const trades: PdMidSweepTrade[] = [];
  const levels: PdMidSweepDayLevels[] = [];
  let busyUntil = -1;
  let levelDay = -1;

  for (let i = 0; i < bars.length; i += 1) {
    const dayIndex = dayIndexByBar[i];
    if (dayIndex < 0) continue;
    const day = resolvePreviousDayLevels(days, dayIndex);
    if (!day) continue;
    const pdh = day.pdh;
    const pdl = day.pdl;
    const mid = roundPx(symbol, (pdh + pdl) / 2);
    if (levelDay !== dayIndex) {
      levelDay = dayIndex;
      levels.push({ dayKey: day.dayKey, fromTime: bars[i].time, toTime: bars[i].time + periodSec, pdh, pdl, mid });
    } else {
      levels[levels.length - 1].toTime = bars[i].time + periodSec;
    }
    if (i <= busyUntil) continue;

    const bar = bars[i];
    let side: 'BUY' | 'SELL' | null = null;
    if (bar.open > mid && bar.high > pdh && bar.close < pdh && bar.close > mid) side = 'SELL';
    else if (bar.open < mid && bar.low < pdl && bar.close > pdl && bar.close < mid) side = 'BUY';
    if (!side) continue;

    const dir = side === 'BUY' ? 1 : -1;
    const entry = roundPx(symbol, bar.close);
    const stopLoss = roundPx(symbol, entry - dir * settings.stopLossPoints);
    const tp1 = mid;
    const tp2 = roundPx(symbol, side === 'BUY' ? pdh : pdl);
    const outcome = followTrade(bars, i + 1, side, entry, stopLoss, tp1, tp2);
    const level = side === 'BUY' ? `PDL ${pdl}` : `PDH ${pdh}`;
    trades.push({
      side,
      time: bar.time,
      dayKey: day.dayKey,
      pdh,
      pdl,
      mid,
      entry,
      stopLoss,
      tp1,
      tp2,
      exit: outcome.exit,
      exitPrice: outcome.exitPrice,
      exitTime: outcome.exitTime,
      tp1Hit: outcome.tp1Hit,
      points: outcome.points,
      maxFavorablePrice: outcome.maxFavorablePrice,
      maxFavorablePoints: outcome.maxFavorablePoints,
      reason: `${side}: ${level} swept and the candle closed back inside. 50% ${mid}. SL ${settings.stopLossPoints} pts · TP1 ${tp1} (half, SL to entry) · TP2 ${tp2}.`,
    });
    busyUntil = outcome.exitIndex;
  }

  return { trades, levels };
}

/** Closed M15 candles only (MetaRPC bars are broker server time; `realNowSec` is real time). */
export function closedPdMidSweepBars(bars: PriceBar[], realNowSec = Math.floor(Date.now() / 1000)): PriceBar[] {
  const sorted = [...bars].sort((a, b) => a.time - b.time);
  return completedBars(sorted, PD_FVG_SIGNAL_TF_SEC, realNowSec + brokerServerOffsetSec(sorted));
}

/** Forward test, alerts and auto trade: BUY or SELL when the latest closed candle is a setup (market entry). */
export function evaluatePdMidSweepLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
  d1Bars?: PriceBar[];
  nowSec?: number;
}): {
  signal: TradeSignal;
  note?: string;
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
  alertKey?: string;
  setupAgeSec?: number;
  signalSec?: number;
} {
  const realNow = input.nowSec ?? Math.floor(Date.now() / 1000);
  const closed = closedPdMidSweepBars(input.bars, realNow);
  const last = closed.at(-1);
  if (!last) return { signal: 'HOLD', note: 'PDH/PDL 50% Sweep is waiting for M15 candles.' };
  const scan = scanPdMidSweep(closed, input.params, input.symbol, input.d1Bars ?? [], {
    nowSec: realNow + brokerServerOffsetSec(closed),
  });
  const today = scan.levels.at(-1);
  if (!today) return { signal: 'HOLD', note: 'PDH/PDL 50% Sweep is waiting for a completed previous trading day.' };
  const trade = scan.trades.at(-1);
  if (!trade || trade.time !== last.time) {
    return { signal: 'HOLD', note: `PDH ${today.pdh} · 50% ${today.mid} · PDL ${today.pdl}. No sweep on the latest closed candle.` };
  }
  return {
    signal: trade.side,
    alertKey: `${PD_MID_SWEEP_ID}:${trade.time}:${trade.side}`,
    note: trade.reason,
    // The backtest enters at the close of the sweep candle.
    setupAgeSec: Math.max(0, nowOnBarClock(input.bars, realNow) - trade.time - PD_FVG_SIGNAL_TF_SEC),
    signalSec: PD_FVG_SIGNAL_TF_SEC,
    entryPrice: trade.entry,
    stopLoss: trade.stopLoss,
    takeProfit: trade.tp2,
    takeProfit1: trade.tp1,
    takeProfit2: trade.tp2,
    takeProfit3: trade.tp2,
  };
}
