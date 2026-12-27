import { priceDigits } from './chart-trade-levels.util';
import { emaLadderReportGrossPoints } from './ema-200-cross.strategy';
import { simulateHalfProfitTrail } from './half-profit-trail.util';
import { detectSwings } from './smc/smc-detect';
import { SMC_PERIOD_SEC, SMC_TF } from './smc/smc.types';
import { isFxSpotSessionOpen, tradeOnSelectedDays } from './strategy-ist-calendar.util';
import { LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';

export const MTF_TREND_TF = {
  M5: SMC_TF.M5,
  M15: SMC_TF.M15,
  H1: SMC_TF.H1,
  H4: SMC_TF.H4,
} as const;

export interface MtfTrendBarSet {
  m5: PriceBar[];
  m15: PriceBar[];
  h1: PriceBar[];
  h4: PriceBar[];
}

export interface MtfTrendFollowingParams {
  fastPeriod: number;
  slowPeriod: number;
  swingLeft: number;
  swingRight: number;
  pullbackMaxPoints: number;
  stopLossPoints: number;
  takeProfitPoints: number;
  takeProfit2Points: number;
  takeProfit3Points: number;
  trailBufferPoints: number;
}

export interface MtfTrendSetup {
  side: 'BUY' | 'SELL';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  reason: string;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

function emaSeries(values: number[], period: number): number[] {
  const out = Array.from({ length: values.length }, () => Number.NaN);
  if (values.length < period || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

const MTF_TREND_DEFAULT_SL = 1;
const MTF_TREND_DEFAULT_TP1 = 1.5;
const MTF_TREND_DEFAULT_TP2 = 3;
const MTF_TREND_DEFAULT_TP3 = 4.5;

export function resolveMtfTrendFollowingParams(params: StrategyParams | Record<string, number>): MtfTrendFollowingParams {
  const read = (key: keyof StrategyParams, fallback: number) => {
    const value = params[key as keyof StrategyParams];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  const readPositive = (key: keyof StrategyParams, fallback: number, min: number) => {
    const value = params[key as keyof StrategyParams];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return Math.max(min, value);
    }
    return fallback;
  };
  const fast = Math.max(2, Math.floor(read('fastPeriod', 9)));
  const slow = Math.max(fast + 1, Math.floor(read('slowPeriod', 15)));
  return {
    fastPeriod: fast,
    slowPeriod: slow,
    swingLeft: Math.max(1, Math.floor(read('swingLeft', 2))),
    swingRight: Math.max(1, Math.floor(read('swingRight', 2))),
    pullbackMaxPoints: Math.max(0.05, read('confirmPullbackMaxPoints', 0.5)),
    stopLossPoints: readPositive('stopLossPoints', MTF_TREND_DEFAULT_SL, 0.01),
    takeProfitPoints: readPositive('takeProfitPoints', MTF_TREND_DEFAULT_TP1, 0.01),
    takeProfit2Points: readPositive('takeProfit2Points', MTF_TREND_DEFAULT_TP2, 0.01),
    takeProfit3Points: readPositive('takeProfit3Points', MTF_TREND_DEFAULT_TP3, 0.01),
    trailBufferPoints: Math.max(0, read('trailBufferPoints', 0)),
  };
}

function lastClosedIndex(bars: PriceBar[], periodSec: number, asOfSec: number): number {
  let idx = -1;
  for (let i = 0; i < bars.length; i += 1) {
    if (bars[i].time + periodSec <= asOfSec) idx = i;
    else break;
  }
  return idx;
}

function emaAlignment(
  bars: PriceBar[],
  periodSec: number,
  asOfSec: number,
  cfg: MtfTrendFollowingParams,
  side: 'BUY' | 'SELL',
): boolean {
  const idx = lastClosedIndex(bars, periodSec, asOfSec);
  if (idx < cfg.slowPeriod) return false;
  const slice = bars.slice(0, idx + 1);
  const closes = slice.map((bar) => bar.close);
  const fast = emaSeries(closes, cfg.fastPeriod);
  const slow = emaSeries(closes, cfg.slowPeriod);
  const f = fast[idx];
  const s = slow[idx];
  if (!Number.isFinite(f) || !Number.isFinite(s)) return false;
  return side === 'BUY' ? f > s : f < s;
}

function structureBias(
  bars: PriceBar[],
  periodSec: number,
  asOfSec: number,
  cfg: MtfTrendFollowingParams,
  side: 'BUY' | 'SELL',
): boolean {
  const idx = lastClosedIndex(bars, periodSec, asOfSec);
  if (idx < cfg.swingLeft + cfg.swingRight + 4) return false;
  const slice = bars.slice(0, idx + 1);
  const swings = detectSwings(slice, periodSec, cfg.swingLeft, cfg.swingRight).filter(
    (swing) => swing.confirmTime <= asOfSec,
  );
  const highs = swings.filter((row) => row.kind === 'HIGH').slice(-2);
  const lows = swings.filter((row) => row.kind === 'LOW').slice(-2);
  if (highs.length < 2 || lows.length < 2) return false;
  if (side === 'BUY') {
    return highs[1].price > highs[0].price && lows[1].price > lows[0].price;
  }
  return highs[1].price < highs[0].price && lows[1].price < lows[0].price;
}

function m15PullbackOk(
  bars: PriceBar[],
  asOfSec: number,
  cfg: MtfTrendFollowingParams,
  side: 'BUY' | 'SELL',
): boolean {
  const idx = lastClosedIndex(bars, SMC_PERIOD_SEC.M15, asOfSec);
  if (idx < cfg.slowPeriod) return false;
  const slice = bars.slice(0, idx + 1);
  const closes = slice.map((bar) => bar.close);
  const fast = emaSeries(closes, cfg.fastPeriod);
  const slow = emaSeries(closes, cfg.slowPeriod);
  const bar = slice[idx];
  const emaFast = fast[idx];
  const emaSlow = slow[idx];
  if (!Number.isFinite(emaFast) || !Number.isFinite(emaSlow)) return false;
  const zoneTop = Math.max(emaFast, emaSlow);
  const zoneBottom = Math.min(emaFast, emaSlow);
  const tol = cfg.pullbackMaxPoints;
  if (side === 'BUY') {
    const touched = bar.low <= zoneTop + tol;
    const held = bar.close >= zoneBottom - tol;
    return touched && held;
  }
  const touched = bar.high >= zoneBottom - tol;
  const held = bar.close <= zoneTop + tol;
  return touched && held;
}

function tradeLevels(symbol: string, side: 'BUY' | 'SELL', entry: number, cfg: MtfTrendFollowingParams) {
  const sl = cfg.stopLossPoints;
  const stopLoss = side === 'BUY' ? roundPx(symbol, entry - sl) : roundPx(symbol, entry + sl);
  const tp1 = side === 'BUY' ? roundPx(symbol, entry + cfg.takeProfitPoints) : roundPx(symbol, entry - cfg.takeProfitPoints);
  const tp2 = side === 'BUY' ? roundPx(symbol, entry + cfg.takeProfit2Points) : roundPx(symbol, entry - cfg.takeProfit2Points);
  const tp3 = side === 'BUY' ? roundPx(symbol, entry + cfg.takeProfit3Points) : roundPx(symbol, entry - cfg.takeProfit3Points);
  return { stopLoss, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3 };
}

function bullishM5(bar: PriceBar): boolean {
  return bar.close > bar.open;
}

function bearishM5(bar: PriceBar): boolean {
  return bar.close < bar.open;
}

function markTargetTouches(
  side: 'BUY' | 'SELL',
  entry: number,
  tp1: number,
  tp2: number,
  tp3: number,
  price: number,
  hits: { tp1Hit: boolean; tp2Hit: boolean; tp3Hit: boolean },
) {
  const dir = side === 'BUY' ? 1 : -1;
  if ((price - entry) * dir >= (tp1 - entry) * dir - 1e-9) hits.tp1Hit = true;
  if ((price - entry) * dir >= (tp2 - entry) * dir - 1e-9) hits.tp2Hit = true;
  if ((price - entry) * dir >= (tp3 - entry) * dir - 1e-9) hits.tp3Hit = true;
}

function setupReason(side: 'BUY' | 'SELL'): string {
  const dir = side === 'BUY' ? 'bullish' : 'bearish';
  return `MTF Trend Following: H4+H1 EMA 9/15 ${dir}, HH+HL structure, M15 EMA pullback, M5 ${dir} close confirmation`;
}

/** `signalSec`: length of the candles in `bars.m5`, when a backtest puts another timeframe there. */
export function scanMtfTrendFollowingSetups(
  bars: MtfTrendBarSet,
  params: StrategyParams | Record<string, number>,
  symbol: string,
  rangeFromSec?: number,
  signalSec: number = SMC_PERIOD_SEC.M5,
): MtfTrendSetup[] {
  const cfg = resolveMtfTrendFollowingParams(params);
  const { m5, m15, h1, h4 } = bars;
  const setups: MtfTrendSetup[] = [];
  const minWarmup = Math.max(cfg.slowPeriod + 5, 30);
  if (m5.length < minWarmup + 2 || m15.length < minWarmup || h1.length < minWarmup || h4.length < minWarmup) {
    return setups;
  }

  let busyUntil = -1;
  let rangeEntered = rangeFromSec === undefined;
  for (let i = minWarmup; i < m5.length - 1; i += 1) {
    const signal = m5[i];
    const entryBar = m5[i + 1];
    const signalClose = signal.time + signalSec;
    if (!rangeEntered && rangeFromSec !== undefined && signalClose >= rangeFromSec) {
      rangeEntered = true;
      busyUntil = -1;
    }
    if (signalClose <= busyUntil) continue;
    if (!tradeOnSelectedDays(entryBar.time, 'ALL')) continue;

    const trySide = (side: 'BUY' | 'SELL') => {
      if (side === 'BUY' && !bullishM5(signal)) return undefined;
      if (side === 'SELL' && !bearishM5(signal)) return undefined;
      if (!emaAlignment(h4, SMC_PERIOD_SEC.H4, signalClose, cfg, side)) return undefined;
      if (!emaAlignment(h1, SMC_PERIOD_SEC.H1, signalClose, cfg, side)) return undefined;
      if (!structureBias(h4, SMC_PERIOD_SEC.H4, signalClose, cfg, side)) return undefined;
      if (!structureBias(h1, SMC_PERIOD_SEC.H1, signalClose, cfg, side)) return undefined;
      if (!m15PullbackOk(m15, signalClose, cfg, side)) return undefined;

      const entry = roundPx(symbol, entryBar.open);
      const { stopLoss, takeProfit1, takeProfit2, takeProfit3 } = tradeLevels(symbol, side, entry, cfg);
      if (side === 'BUY' && (stopLoss >= entry || takeProfit1 <= entry)) return undefined;
      if (side === 'SELL' && (stopLoss <= entry || takeProfit1 >= entry)) return undefined;

      return {
        side,
        signalTime: signal.time,
        entryTime: entryBar.time,
        entryPrice: entry,
        stopLoss,
        takeProfit1,
        takeProfit2,
        takeProfit3,
        reason: setupReason(side),
      } satisfies MtfTrendSetup;
    };

    const buy = trySide('BUY');
    const sell = trySide('SELL');
    const pick = buy ?? sell;
    if (!pick) continue;

    setups.push(pick);
    busyUntil = pick.entryTime;
    const entryIdx = i + 1;
    for (let j = entryIdx; j < m5.length; j += 1) {
      const bar = m5[j];
      const stopHit = pick.side === 'BUY' ? bar.low <= pick.stopLoss : bar.high >= pick.stopLoss;
      const fullTp = pick.side === 'BUY' ? bar.high >= pick.takeProfit3 : bar.low <= pick.takeProfit3;
      if (stopHit || fullTp) {
        busyUntil = bar.time;
        break;
      }
    }
  }
  return setups;
}

/** Ladder sim — SL trails at peak lock % of best favorable move (matches live / backtest ALL). */
export function simulateMtfTrendLadder(
  setup: Pick<MtfTrendSetup, 'side' | 'entryPrice' | 'stopLoss' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3' | 'entryTime'>,
  bars: PriceBar[],
  symbol = 'XAUUSD',
  options: { peakLockPct?: number } = {},
): {
  exit: 'STOP_LOSS' | 'TARGET_3' | 'OPEN';
  exitPrice: number;
  exitTime: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
} {
  const outcome = simulateHalfProfitTrail(
    {
      side: setup.side,
      entryPrice: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
      time: setup.entryTime,
    },
    bars,
    { symbol, entryTime: setup.entryTime, peakLockPct: options.peakLockPct },
  );
  return {
    exit: outcome.exit === 'STOP_LOSS' ? 'STOP_LOSS' : outcome.exit === 'OPEN' ? 'OPEN' : 'TARGET_3',
    exitPrice: outcome.exitPrice,
    exitTime: outcome.exitTime,
    tp1Hit: outcome.tp1Hit,
    tp2Hit: outcome.tp2Hit,
    tp3Hit: outcome.tp3Hit,
  };
}

export { emaLadderReportGrossPoints as mtfTrendLadderReportGrossPoints };

/** M5 bars cap for MTF backtest — keeps MetaRPC PriceHistory paging manageable. */
/** Align with BACKTEST_MAX_BARS / MetaRPC cap — avoids truncating a 3-month UI range to ~42 days of M5 data. */
export const MTF_BACKTEST_MAX_M5_BARS = 20_000;
/** Live / auto-trade history depth (small to avoid long MetaRPC chains each cycle). */
export const MTF_LIVE_MAX_M5_BARS = 400;

export async function loadMtfTrendBarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
  maxBars = MTF_BACKTEST_MAX_M5_BARS,
): Promise<MtfTrendBarSet> {
  const m5Cap = Math.min(maxBars, MTF_BACKTEST_MAX_M5_BARS);
  const m5 = await load(MTF_TREND_TF.M5, m5Cap);
  const m15 = await load(MTF_TREND_TF.M15, Math.ceil(m5Cap / 3));
  const h1 = await load(MTF_TREND_TF.H1, Math.ceil(m5Cap / 12));
  const h4 = await load(MTF_TREND_TF.H4, Math.ceil(m5Cap / 48));
  return { m5, m15, h1, h4 };
}

export function evaluateMtfTrendFollowingLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: MtfTrendBarSet;
  ask: number;
  bid: number;
  nowSec?: number;
}): LiveSignalEvaluation {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  if (!isFxSpotSessionOpen(nowSec)) {
    return { signal: 'HOLD', note: 'Weekend market break — no MTF Trend Following live signal (Sat–Sun IST).' };
  }
  const m5 = input.bars.m5.filter((bar) => bar.time + SMC_PERIOD_SEC.M5 <= nowSec);
  if (m5.length < 35) {
    return { signal: 'HOLD', note: 'MTF Trend Following is waiting for closed M5 candles.' };
  }
  const completed: MtfTrendBarSet = {
    m5,
    m15: input.bars.m15.filter((bar) => bar.time + SMC_PERIOD_SEC.M15 <= nowSec),
    h1: input.bars.h1.filter((bar) => bar.time + SMC_PERIOD_SEC.H1 <= nowSec),
    h4: input.bars.h4.filter((bar) => bar.time + SMC_PERIOD_SEC.H4 <= nowSec),
  };
  const setups = scanMtfTrendFollowingSetups(completed, input.params, input.symbol);
  const latest = setups.at(-1);
  const signalBar = m5.at(-1)!;
  const entryTime = signalBar.time + SMC_PERIOD_SEC.M5;
  if (!latest || latest.signalTime !== signalBar.time) {
    return { signal: 'HOLD', note: 'No MTF Trend Following setup on the latest closed M5 candle.' };
  }
  if (nowSec < entryTime) {
    return { signal: 'HOLD', note: 'M5 signal confirmed — enter at next M5 open after this candle closes.' };
  }
  return {
    signal: latest.side,
    alertKey: `MTF_TREND_FOLLOWING:${latest.signalTime}`,
    setupEntryTime: entryTime,
    note: latest.reason,
    entryPrice: latest.entryPrice,
    stopLoss: latest.stopLoss,
    takeProfit: latest.takeProfit3,
    takeProfit1: latest.takeProfit1,
    takeProfit2: latest.takeProfit2,
    takeProfit3: latest.takeProfit3,
  };
}
