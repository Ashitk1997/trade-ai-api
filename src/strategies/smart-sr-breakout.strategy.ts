import { priceDigits } from './chart-trade-levels.util';
import { simulateHalfProfitTrail } from './half-profit-trail.util';
import {
  MTF_BACKTEST_MAX_M5_BARS,
  MTF_LIVE_MAX_M5_BARS,
  MtfTrendBarSet,
  loadMtfTrendBarSet,
} from './mtf-trend-following.strategy';
import { completedBars } from './smc/smc-detect';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import { isFxSpotSessionOpen } from './strategy-ist-calendar.util';
import { LiveSignalEvaluation, PriceBar, StrategyParams } from './strategy.types';
import { volatilityAtrSeries } from './volatility-breakout.strategy';

export { loadMtfTrendBarSet as loadSmartSrBarSet, MTF_BACKTEST_MAX_M5_BARS, MTF_LIVE_MAX_M5_BARS };

export interface SmartSrBreakoutParams {
  pivotLen: number;
  zoneAtr: number;
  slBufferAtr: number;
  useTrendFilter: boolean;
  emaFastLen: number;
  emaSlowLen: number;
  breakoutBuffer: number;
  rr2: number;
  rr3: number;
}

export interface SmartSrSetup {
  side: 'BUY' | 'SELL';
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  resistance: number;
  support: number;
  reason: string;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

export function resolveSmartSrBreakoutParams(params: StrategyParams | Record<string, number>): SmartSrBreakoutParams {
  const read = (key: string, fallback: number) => {
    const value = params[key as keyof StrategyParams];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  const readFlag = (key: string, fallback: number) => read(key, fallback) >= 0.5;
  const pivot = Math.max(2, Math.floor(read('swingLeft', read('swingRight', 5))));
  return {
    pivotLen: pivot,
    zoneAtr: Math.max(0.01, read('zoneAtr', 0.15)),
    slBufferAtr: Math.max(0.01, read('slBufferAtr', 0.15)),
    useTrendFilter: readFlag('useEmaFilter', 0),
    emaFastLen: Math.max(2, Math.floor(read('fastPeriod', 50))),
    emaSlowLen: Math.max(3, Math.floor(read('slowPeriod', 200))),
    breakoutBuffer: Math.max(0, read('breakoutMinPoints', 0)),
    rr2: Math.max(0.5, read('rewardMultiple', 2)),
    rr3: Math.max(1, read('minRewardMultiple', 3)),
  };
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

function isPivotHigh(bars: PriceBar[], idx: number, len: number): number | null {
  if (idx < len || idx >= bars.length - len) return null;
  const h = bars[idx].high;
  for (let j = idx - len; j <= idx + len; j += 1) {
    if (j === idx) continue;
    if (bars[j].high >= h) return null;
  }
  return h;
}

function isPivotLow(bars: PriceBar[], idx: number, len: number): number | null {
  if (idx < len || idx >= bars.length - len) return null;
  const l = bars[idx].low;
  for (let j = idx - len; j <= idx + len; j += 1) {
    if (j === idx) continue;
    if (bars[j].low <= l) return null;
  }
  return l;
}

function buildLastPivotSeries(bars: PriceBar[], pivotLen: number): { lastHigh: number[]; lastLow: number[] } {
  const n = bars.length;
  const lastHigh: number[] = new Array(n).fill(Number.NaN);
  const lastLow: number[] = new Array(n).fill(Number.NaN);
  let lh = Number.NaN;
  let ll = Number.NaN;
  for (let i = 0; i < n; i += 1) {
    const pivotAt = i - pivotLen;
    if (pivotAt >= pivotLen) {
      const ph = isPivotHigh(bars, pivotAt, pivotLen);
      if (ph != null) lh = ph;
      const pl = isPivotLow(bars, pivotAt, pivotLen);
      if (pl != null) ll = pl;
    }
    lastHigh[i] = lh;
    lastLow[i] = ll;
  }
  return { lastHigh, lastLow };
}

function mapHtfSeriesToChart(
  chartBars: PriceBar[],
  chartPeriodSec: number,
  htfBars: PriceBar[],
  htfPeriodSec: number,
  htfValues: number[],
): number[] {
  const out = new Array(chartBars.length).fill(Number.NaN);
  let htfIdx = 0;
  for (let i = 0; i < chartBars.length; i += 1) {
    const chartClose = chartBars[i].time + chartPeriodSec;
    while (htfIdx + 1 < htfBars.length && htfBars[htfIdx + 1].time + htfPeriodSec <= chartClose) {
      htfIdx += 1;
    }
    const lagIdx = htfIdx > 0 ? htfIdx - 1 : htfIdx;
    const value = htfValues[lagIdx];
    if (Number.isFinite(value)) out[i] = value;
  }
  return out;
}

function nearestAbove(a: number, b: number, c: number, price: number): number | null {
  const candidates = [a, b, c].filter((v) => Number.isFinite(v) && v > price);
  return candidates.length ? Math.min(...candidates) : null;
}

function nearestBelow(a: number, b: number, c: number, price: number): number | null {
  const candidates = [a, b, c].filter((v) => Number.isFinite(v) && v < price);
  return candidates.length ? Math.max(...candidates) : null;
}

function trendBias(
  c4: number,
  e4Fast: number,
  e4Slow: number,
  c1: number,
  e1Fast: number,
  e1Slow: number,
): 'BULL' | 'BEAR' | 'NEUTRAL' {
  const bull = c4 > e4Fast && e4Fast > e4Slow && c1 > e1Fast && e1Fast > e1Slow;
  const bear = c4 < e4Fast && e4Fast < e4Slow && c1 < e1Fast && e1Fast < e1Slow;
  if (bull) return 'BULL';
  if (bear) return 'BEAR';
  return 'NEUTRAL';
}

export function chartBarsForSmartSr(mtf: MtfTrendBarSet, chartTimeframe: number): PriceBar[] {
  if (chartTimeframe === 5) return mtf.m5;
  if (chartTimeframe === 15) return mtf.m15;
  if (chartTimeframe === 60 || chartTimeframe === 16385) return mtf.h1;
  if (chartTimeframe === 240 || chartTimeframe === 16388) return mtf.h4;
  return mtf.m15;
}

export function chartPeriodSec(timeframe: number): number {
  if (timeframe === 5) return SMC_PERIOD_SEC.M5;
  if (timeframe === 15) return SMC_PERIOD_SEC.M15;
  if (timeframe === 60 || timeframe === 16385) return SMC_PERIOD_SEC.H1;
  if (timeframe === 240 || timeframe === 16388) return SMC_PERIOD_SEC.H4;
  return SMC_PERIOD_SEC.M15;
}

interface AlignedMtf {
  h4High: number[];
  h4Low: number[];
  h1High: number[];
  h1Low: number[];
  m15High: number[];
  m15Low: number[];
  atr4: number[];
  c4: number[];
  c1: number[];
  e4Fast: number[];
  e4Slow: number[];
  e1Fast: number[];
  e1Slow: number[];
}

function buildAlignment(chartBars: PriceBar[], mtf: MtfTrendBarSet, cfg: SmartSrBreakoutParams, chartPeriod: number): AlignedMtf {
  const h4Pivot = buildLastPivotSeries(mtf.h4, cfg.pivotLen);
  const h1Pivot = buildLastPivotSeries(mtf.h1, cfg.pivotLen);
  const m15Pivot = buildLastPivotSeries(mtf.m15, cfg.pivotLen);
  const h4Closes = mtf.h4.map((bar) => bar.close);
  const h1Closes = mtf.h1.map((bar) => bar.close);
  const h4Atr = volatilityAtrSeries(mtf.h4, 14).map((v) => v ?? Number.NaN);
  const e4Fast = emaSeries(h4Closes, cfg.emaFastLen);
  const e4Slow = emaSeries(h4Closes, cfg.emaSlowLen);
  const e1Fast = emaSeries(h1Closes, cfg.emaFastLen);
  const e1Slow = emaSeries(h1Closes, cfg.emaSlowLen);

  return {
    h4High: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h4, SMC_PERIOD_SEC.H4, h4Pivot.lastHigh),
    h4Low: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h4, SMC_PERIOD_SEC.H4, h4Pivot.lastLow),
    h1High: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h1, SMC_PERIOD_SEC.H1, h1Pivot.lastHigh),
    h1Low: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h1, SMC_PERIOD_SEC.H1, h1Pivot.lastLow),
    m15High: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.m15, SMC_PERIOD_SEC.M15, m15Pivot.lastHigh),
    m15Low: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.m15, SMC_PERIOD_SEC.M15, m15Pivot.lastLow),
    atr4: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h4, SMC_PERIOD_SEC.H4, h4Atr),
    c4: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h4, SMC_PERIOD_SEC.H4, h4Closes),
    c1: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h1, SMC_PERIOD_SEC.H1, h1Closes),
    e4Fast: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h4, SMC_PERIOD_SEC.H4, e4Fast),
    e4Slow: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h4, SMC_PERIOD_SEC.H4, e4Slow),
    e1Fast: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h1, SMC_PERIOD_SEC.H1, e1Fast),
    e1Slow: mapHtfSeriesToChart(chartBars, chartPeriod, mtf.h1, SMC_PERIOD_SEC.H1, e1Slow),
  };
}

function tradeLevels(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  prevResistance: number | null,
  prevSupport: number | null,
  zoneWidth: number,
  atr4: number,
  cfg: SmartSrBreakoutParams,
  aligned: AlignedMtf,
  barIndex: number,
): Pick<SmartSrSetup, 'stopLoss' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3'> | undefined {
  const slScale = cfg.slBufferAtr / cfg.zoneAtr;
  let stopLoss: number;
  if (side === 'BUY') {
    if (prevResistance == null) return undefined;
    const sl = prevResistance - zoneWidth * slScale;
    stopLoss = sl < entry ? sl : entry - (atr4 * cfg.slBufferAtr) / cfg.zoneAtr;
    stopLoss = roundPx(symbol, stopLoss);
    if (stopLoss >= entry) return undefined;
    const risk = entry - stopLoss;
    const tp1Raw = nearestAbove(
      aligned.h4High[barIndex],
      aligned.h1High[barIndex],
      aligned.m15High[barIndex],
      entry,
    );
    const tp1 = tp1Raw != null && tp1Raw > entry ? roundPx(symbol, tp1Raw) : roundPx(symbol, entry + risk * cfg.rr2);
    return {
      stopLoss,
      takeProfit1: tp1,
      takeProfit2: roundPx(symbol, entry + risk * cfg.rr2),
      takeProfit3: roundPx(symbol, entry + risk * cfg.rr3),
    };
  }
  if (prevSupport == null) return undefined;
  const sl = prevSupport + zoneWidth * slScale;
  stopLoss = sl > entry ? sl : entry + (atr4 * cfg.slBufferAtr) / cfg.zoneAtr;
  stopLoss = roundPx(symbol, stopLoss);
  if (stopLoss <= entry) return undefined;
  const risk = stopLoss - entry;
  const tp1Raw = nearestBelow(aligned.h4Low[barIndex], aligned.h1Low[barIndex], aligned.m15Low[barIndex], entry);
  const tp1 = tp1Raw != null && tp1Raw < entry ? roundPx(symbol, tp1Raw) : roundPx(symbol, entry - risk * cfg.rr2);
  return {
    stopLoss,
    takeProfit1: tp1,
    takeProfit2: roundPx(symbol, entry - risk * cfg.rr2),
    takeProfit3: roundPx(symbol, entry - risk * cfg.rr3),
  };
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

/** SL trails at peak lock % of peak favorable move (same as all ladder / ALL backtests). */
export function simulateSmartSrLadder(
  setup: Pick<SmartSrSetup, 'side' | 'entryPrice' | 'stopLoss' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3' | 'entryTime'>,
  bars: PriceBar[],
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
    { entryTime: setup.entryTime, peakLockPct: options.peakLockPct },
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

/** `chart`: candles of a timeframe that is not in `mtf` (backtest). */
export function scanSmartSrBreakoutSetups(
  mtf: MtfTrendBarSet,
  paramsInput: StrategyParams | Record<string, number>,
  symbol: string,
  chartTimeframe = 15,
  rangeFromSec?: number,
  chart?: { bars: PriceBar[]; periodSec: number },
): SmartSrSetup[] {
  const cfg = resolveSmartSrBreakoutParams(paramsInput);
  const chartBars = chart?.bars ?? chartBarsForSmartSr(mtf, chartTimeframe);
  const chartPeriod = chart?.periodSec ?? chartPeriodSec(chartTimeframe);
  if (chartBars.length < cfg.emaSlowLen + cfg.pivotLen * 2 + 10) return [];

  const aligned = buildAlignment(chartBars, mtf, cfg, chartPeriod);
  const setups: SmartSrSetup[] = [];
  let busyUntil = -1;
  let rangeEntered = rangeFromSec === undefined;

  for (let i = 1; i < chartBars.length; i += 1) {
    const bar = chartBars[i];
    const prev = chartBars[i - 1];
    const signalClose = bar.time + chartPeriod;
    if (!rangeEntered && rangeFromSec !== undefined && signalClose >= rangeFromSec) {
      rangeEntered = true;
      busyUntil = -1;
    }
    if (signalClose <= busyUntil) continue;

    const atr4 = aligned.atr4[i];
    if (!Number.isFinite(atr4) || atr4 <= 0) continue;
    const zoneWidth = atr4 * cfg.zoneAtr;

    const prevResistance = nearestAbove(aligned.h4High[i - 1], aligned.h1High[i - 1], aligned.m15High[i - 1], prev.close);
    const prevSupport = nearestBelow(aligned.h4Low[i - 1], aligned.h1Low[i - 1], aligned.m15Low[i - 1], prev.close);
    const buf = cfg.breakoutBuffer;

    const buyBreakout = prevResistance != null
      && bar.close > prevResistance + buf
      && prev.close <= prevResistance + buf;
    const sellBreakout = prevSupport != null
      && bar.close < prevSupport - buf
      && prev.close >= prevSupport - buf;

    const bias = trendBias(aligned.c4[i], aligned.e4Fast[i], aligned.e4Slow[i], aligned.c1[i], aligned.e1Fast[i], aligned.e1Slow[i]);
    const buySignal = buyBreakout && (!cfg.useTrendFilter || bias === 'BULL');
    const sellSignal = sellBreakout && (!cfg.useTrendFilter || bias === 'BEAR');
    if (!buySignal && !sellSignal) continue;

    const side: 'BUY' | 'SELL' = buySignal ? 'BUY' : 'SELL';
    const entry = roundPx(symbol, bar.close);
    const levels = tradeLevels(symbol, side, entry, prevResistance, prevSupport, zoneWidth, atr4, cfg, aligned, i);
    if (!levels) continue;

    const resistance = nearestAbove(aligned.h4High[i], aligned.h1High[i], aligned.m15High[i], bar.close);
    const support = nearestBelow(aligned.h4Low[i], aligned.h1Low[i], aligned.m15Low[i], bar.close);

    setups.push({
      side,
      signalTime: bar.time,
      entryTime: bar.time,
      entryPrice: entry,
      stopLoss: levels.stopLoss,
      takeProfit1: levels.takeProfit1,
      takeProfit2: levels.takeProfit2,
      takeProfit3: levels.takeProfit3,
      resistance: resistance ?? entry,
      support: support ?? entry,
      reason: side === 'BUY'
        ? `MTF S/R breakout above ${prevResistance?.toFixed(2)} (4H+1H+15M pivots). TP1 next resistance.`
        : `MTF S/R breakdown below ${prevSupport?.toFixed(2)} (4H+1H+15M pivots). TP1 next support.`,
    });
    busyUntil = bar.time;

    const entryIdx = i;
    for (let j = entryIdx + 1; j < chartBars.length; j += 1) {
      const walk = chartBars[j];
      const stopHit = side === 'BUY' ? walk.low <= levels.stopLoss : walk.high >= levels.stopLoss;
      const fullTp = side === 'BUY' ? walk.high >= levels.takeProfit3 : walk.low <= levels.takeProfit3;
      if (stopHit || fullTp) {
        busyUntil = walk.time;
        break;
      }
    }
  }
  return setups;
}

export function evaluateSmartSrBreakoutLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: MtfTrendBarSet;
  chartTimeframe?: number;
  nowSec?: number;
}): LiveSignalEvaluation {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  if (!isFxSpotSessionOpen(nowSec)) {
    return { signal: 'HOLD', note: 'Weekend market break — no Smart S/R Breakout live signal (Sat–Sun IST).' };
  }
  const tf = input.chartTimeframe ?? 15;
  const chartPeriod = chartPeriodSec(tf);
  const completed: MtfTrendBarSet = {
    m5: completedBars(input.bars.m5, SMC_PERIOD_SEC.M5, nowSec),
    m15: completedBars(input.bars.m15, SMC_PERIOD_SEC.M15, nowSec),
    h1: completedBars(input.bars.h1, SMC_PERIOD_SEC.H1, nowSec),
    h4: completedBars(input.bars.h4, SMC_PERIOD_SEC.H4, nowSec),
  };
  const chartRaw = chartBarsForSmartSr(completed, tf);
  if (chartRaw.length < 30) {
    return { signal: 'HOLD', note: 'Smart S/R Breakout is waiting for closed chart candles.' };
  }
  const setups = scanSmartSrBreakoutSetups(completed, input.params, input.symbol, tf);
  const latest = setups.at(-1);
  const signalBar = chartRaw.at(-1);
  if (!latest || !signalBar || latest.signalTime !== signalBar.time) {
    return { signal: 'HOLD', note: 'No Smart S/R breakout on the latest closed candle.' };
  }
  if (nowSec < signalBar.time + chartPeriod) {
    return { signal: 'HOLD', note: 'Waiting for the signal candle to close.' };
  }
  return {
    signal: latest.side,
    alertKey: `SMART_SR_BREAKOUT:${tf}:${latest.signalTime}`,
    setupEntryTime: latest.entryTime,
    note: latest.reason,
    entryPrice: latest.entryPrice,
    stopLoss: latest.stopLoss,
    takeProfit: latest.takeProfit3,
    takeProfit1: latest.takeProfit1,
    takeProfit2: latest.takeProfit2,
    takeProfit3: latest.takeProfit3,
  };
}