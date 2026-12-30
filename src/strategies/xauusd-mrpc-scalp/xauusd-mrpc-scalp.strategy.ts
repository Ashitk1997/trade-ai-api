import { priceDigits } from '../chart-trade-levels.util';
import {
  completedBars,
  confirmedBias,
  dealingRange,
  detectFairValueGaps,
  detectStructure,
  detectSweeps,
  detectSwings,
} from '../smc/smc-detect';
import type { SmcDirection } from '../smc/smc.types';
import { resolveSmcParams } from '../smc/smc-gold.strategy';
import { simulateHalfProfitTrail } from '../half-profit-trail.util';
import { BacktestTrade, LiveSignalEvaluation, PriceBar, StrategyParams, TradeSignal } from '../strategy.types';
import { readXauusdMrpcScalpConfig } from './xauusd-mrpc-scalp.config';
import { adxSeries, atrSeries, bollingerBands, emaSeries, rsiSeries, swingLevels } from './xauusd-mrpc-scalp.indicators';
import {
  XAUUSD_MRPC_PERIOD_SEC,
  XAUUSD_MRPC_TF,
  XauusdMrpcScalpBacktestReport,
  XauusdMrpcScalpBarSet,
  XauusdMrpcScalpSetup,
  XauusdMrpcScalpStructuredSignal,
} from './xauusd-mrpc-scalp.types';

export const XAUUSD_MRPC_SCALP_ID = 'XAUUSD_MRPC_SCALP' as const;

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

/** History each candle is judged on when a backtest runs another timeframe: enough for EMA 200, and not slower with every candle. */
export const OTHER_FRAME_BARS = 250;

/** The D1 trend needs 210 closed candles (EMA 200); the extra ones let that EMA settle. */
export const XAUUSD_MRPC_D1_BARS = 400;

export async function loadXauusdMrpcScalpBarSet(
  load: (timeframe: number, maxBars: number) => Promise<PriceBar[]>,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<XauusdMrpcScalpBarSet> {
  const [d1, h4, h1, m15, m5, m1] = await Promise.all([
    load(XAUUSD_MRPC_TF.D1, XAUUSD_MRPC_D1_BARS),
    load(XAUUSD_MRPC_TF.H4, 400),
    load(XAUUSD_MRPC_TF.H1, 500),
    load(XAUUSD_MRPC_TF.M15, 600),
    load(XAUUSD_MRPC_TF.M5, 800),
    load(XAUUSD_MRPC_TF.M1, 600),
  ]);
  return {
    d1: completedBars(d1, XAUUSD_MRPC_PERIOD_SEC.D1, nowSec),
    h4: completedBars(h4, XAUUSD_MRPC_PERIOD_SEC.H4, nowSec),
    h1: completedBars(h1, XAUUSD_MRPC_PERIOD_SEC.H1, nowSec),
    m15: completedBars(m15, XAUUSD_MRPC_PERIOD_SEC.M15, nowSec),
    m5: completedBars(m5, XAUUSD_MRPC_PERIOD_SEC.M5, nowSec),
    m1: completedBars(m1, XAUUSD_MRPC_PERIOD_SEC.M1, nowSec),
  };
}

export function trendFromEma(bars: PriceBar[]): 'BULLISH' | 'BEARISH' | 'SIDEWAYS' {
  if (bars.length < 210) return 'SIDEWAYS';
  const closes = bars.map((b) => b.close);
  const e9 = emaSeries(closes, 9);
  const e20 = emaSeries(closes, 20);
  const e50 = emaSeries(closes, 50);
  const e200 = emaSeries(closes, 200);
  const i = bars.length - 1;
  const bull = e9[i] > e20[i] && e20[i] > e50[i] && closes[i] > e200[i];
  const bear = e9[i] < e20[i] && e20[i] < e50[i] && closes[i] < e200[i];
  if (bull) return 'BULLISH';
  if (bear) return 'BEARISH';
  return 'SIDEWAYS';
}

function latestStructureLabel(events: ReturnType<typeof detectStructure>, bullish: boolean): string {
  const relevant = events.filter((e) => (bullish ? e.direction === 'BULL' : e.direction === 'BEAR'));
  const last = relevant.at(-1);
  if (!last) return bullish ? 'BULLISH_PENDING' : 'BEARISH_PENDING';
  return `${last.direction}_${last.kind}`;
}

function m5Confirm(bar: PriceBar, side: 'BUY' | 'SELL'): boolean {
  const body = Math.abs(bar.close - bar.open);
  const range = bar.high - bar.low;
  if (range <= 0) return false;
  const ratio = body / range;
  if (side === 'BUY') return bar.close > bar.open && ratio >= 0.45;
  return bar.close < bar.open && ratio >= 0.45;
}

/** Live momentum on M5 — must agree with structural side (blocks counter-trend sells in a buy impulse). */
function m5MomentumSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 25) return null;
  const m5 = bars.at(-1);
  if (!m5) return null;
  const closes = bars.map((b) => b.close);
  const e9 = emaSeries(closes, 9);
  const e20 = emaSeries(closes, 20);
  const i = bars.length - 1;
  const rising = closes[i] > closes[i - 1] && closes[i - 1] >= closes[i - 2];
  const falling = closes[i] < closes[i - 1] && closes[i - 1] <= closes[i - 2];
  const bull = e9[i]! > e20[i]! && closes[i] > e9[i]! && rising && m5Confirm(m5, 'BUY');
  const bear = e9[i]! < e20[i]! && closes[i] < e9[i]! && falling && m5Confirm(m5, 'SELL');
  if (bull) return 'BUY';
  if (bear) return 'SELL';
  return null;
}

/** Lighter gate for growth robot — EMA stack + candle color only. */
function m5ImpulseSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 20) return null;
  const m5 = bars.at(-1)!;
  const closes = bars.map((b) => b.close);
  const e9 = emaSeries(closes, 9);
  const e20 = emaSeries(closes, 20);
  const i = bars.length - 1;
  if (e9[i]! > e20[i]! && m5.close >= m5.open) return 'BUY';
  if (e9[i]! < e20[i]! && m5.close <= m5.open) return 'SELL';
  return null;
}

/** Last resort for growth algo — price vs EMA20 on M5. */
function m5TrendSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 21) return null;
  const closes = bars.map((b) => b.close);
  const e20 = emaSeries(closes, 20).at(-1);
  if (e20 === null || e20 === undefined) return null;
  const m5 = bars.at(-1)!;
  if (m5.close > e20) return 'BUY';
  if (m5.close < e20) return 'SELL';
  return null;
}

/** Append forming M5 candle from live bid/ask (completed-only history lags the chart). */
export function m5WithLiveFormingBar(
  completedM5: PriceBar[],
  bid: number,
  ask: number,
  nowSec = Math.floor(Date.now() / 1000),
): PriceBar[] {
  if (completedM5.length === 0) return completedM5;
  const period = XAUUSD_MRPC_PERIOD_SEC.M5;
  const prev = completedM5.at(-1)!;
  const mid = (bid + ask) / 2;
  const formingOpen = prev.time + period;
  const forming: PriceBar = {
    time: formingOpen,
    open: prev.close,
    high: Math.max(prev.close, prev.high, mid, ask),
    low: Math.min(prev.close, prev.low, mid, bid),
    close: mid,
  };
  if (nowSec < formingOpen) {
    return completedM5;
  }
  return [...completedM5, forming];
}

export function resolveLiveM5TradeSide(
  completedM5: PriceBar[],
  bid: number,
  ask: number,
  nowSec = Math.floor(Date.now() / 1000),
): 'BUY' | 'SELL' | null {
  const live = m5WithLiveFormingBar(completedM5, bid, ask, nowSec);
  return m5ImpulseSide(live) ?? m5MomentumSide(live) ?? m5TrendSide(live);
}

export function diagnoseMrpcRobotRejection(input: {
  bars: PriceBar[];
  bid: number;
  ask: number;
  maxSpread: number;
  nowSec?: number;
  basketSide?: 'BUY' | 'SELL';
}): string {
  const spread = Math.max(0, input.ask - input.bid);
  if (spread > input.maxSpread * 1.25) {
    return `spread ${spread.toFixed(2)} > cap ${input.maxSpread.toFixed(2)}`;
  }
  if (input.bars.length < 20) return 'not enough M5 bars';
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const liveM5 = m5WithLiveFormingBar(input.bars, input.bid, input.ask, nowSec);
  const mom = m5ImpulseSide(liveM5) ?? m5MomentumSide(liveM5) ?? m5TrendSide(liveM5);
  if (!mom) return 'M5 trend flat (price ≈ EMA20)';
  if (input.basketSide && mom !== input.basketSide) {
    return `live M5 ${mom} — open basket is ${input.basketSide} (refill when M5 aligns)`;
  }
  return `ready ${mom} (live M5 incl. forming candle)`;
}

function trendVote(trends: Array<'BULLISH' | 'BEARISH' | 'SIDEWAYS'>, side: 'BUY' | 'SELL'): number {
  const want = side === 'BUY' ? 'BULLISH' : 'BEARISH';
  const oppose = side === 'BUY' ? 'BEARISH' : 'BULLISH';
  let score = 0;
  for (const t of trends) {
    if (t === want) score += 1;
    if (t === oppose) score -= 2;
  }
  return score;
}

function resolveStructuralSide(input: {
  h1Bias: SmcDirection | 'NONE';
  h4Bias: SmcDirection | 'NONE';
  d1Trend: ReturnType<typeof trendFromEma>;
  h4Trend: ReturnType<typeof trendFromEma>;
  h1Trend: ReturnType<typeof trendFromEma>;
}): 'BUY' | 'SELL' | null {
  const trySide = (side: 'BUY' | 'SELL'): boolean => {
    const vote = trendVote([input.d1Trend, input.h4Trend, input.h1Trend], side);
    if (vote < 1) return false;
    const bullStruct = input.h1Bias === 'BULL' && input.h4Bias !== 'BEAR';
    const bearStruct = input.h1Bias === 'BEAR' && input.h4Bias !== 'BULL';
    const h4OnlyBull = input.h1Bias !== 'BEAR' && input.h4Bias === 'BULL';
    const h4OnlyBear = input.h1Bias !== 'BULL' && input.h4Bias === 'BEAR';
    if (side === 'BUY') return bullStruct || h4OnlyBull;
    return bearStruct || h4OnlyBear;
  };
  if (trySide('BUY')) return 'BUY';
  if (trySide('SELL')) return 'SELL';
  return null;
}

function liquidityTag(sweeps: ReturnType<typeof detectSweeps>, side: 'BUY' | 'SELL'): string | null {
  const last = sweeps.at(-1);
  if (!last) return null;
  if (side === 'BUY' && last.direction === 'SELL_SIDE') return 'SELL_SIDE_SWEEP';
  if (side === 'SELL' && last.direction === 'BUY_SIDE') return 'BUY_SIDE_SWEEP';
  return null;
}

function fvgTag(fvgs: ReturnType<typeof detectFairValueGaps>, side: 'BUY' | 'SELL'): string | null {
  const last = fvgs.filter((f) => (side === 'BUY' ? f.direction === 'BULL' : f.direction === 'BEAR')).at(-1);
  if (!last) return null;
  return side === 'BUY' ? 'BULLISH_FVG' : 'BEARISH_FVG';
}

export function analyzeXauusdMrpcScalp(input: {
  symbol: string;
  bars: XauusdMrpcScalpBarSet;
  params?: StrategyParams;
  bid: number;
  ask: number;
  newsStatus?: 'CLEAR' | 'BLOCKED' | 'WARNING' | 'UNKNOWN';
  nowSec?: number;
  /** Past candles: `bars.m5` ends with the closed signal candle, so no forming candle is added. */
  closedCandles?: boolean;
}): XauusdMrpcScalpStructuredSignal {
  const cfg = readXauusdMrpcScalpConfig();
  const smc = resolveSmcParams(input.params);
  const spread = Math.max(0, input.ask - input.bid);
  const warnings: string[] = [];
  const reasons: string[] = [];
  const createdAt = new Date((input.nowSec ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
  const newsStatus = input.newsStatus ?? 'UNKNOWN';

  const minBars = input.bars.h4.length >= 20
    && input.bars.h1.length >= 40
    && input.bars.m15.length >= 50
    && input.bars.m5.length >= 60;
  if (!minBars) {
    return noTradePayload(input.symbol, 'Missing multi-timeframe history (D1→M5).', warnings, newsStatus, createdAt);
  }

  if (spread > cfg.maxSpread) {
    warnings.push(`Spread ${spread.toFixed(2)} exceeds max ${cfg.maxSpread}.`);
    return noTradePayload(input.symbol, 'Spread filter', warnings, newsStatus, createdAt);
  }

  const m15Atr = atrSeries(input.bars.m15, 14);
  const atrNow = m15Atr.at(-1);
  const atrAvg = m15Atr.slice(-30).filter((v): v is number => v !== null);
  const atrMean = atrAvg.length ? atrAvg.reduce((a, b) => a + b, 0) / atrAvg.length : null;
  if (atrNow != null && atrMean !== null && atrMean > 0 && atrNow / atrMean > cfg.atrVolatilityCap) {
    warnings.push('ATR volatility unusually high.');
    return noTradePayload(input.symbol, 'Volatility filter', warnings, newsStatus, createdAt);
  }

  if (cfg.newsFilterEnabled && newsStatus === 'BLOCKED') {
    warnings.push('High-impact USD news window.');
    return noTradePayload(input.symbol, 'News filter', warnings, newsStatus, createdAt);
  }

  const d1Trend = trendFromEma(input.bars.d1);
  const h4Trend = trendFromEma(input.bars.h4);
  const h1Trend = trendFromEma(input.bars.h1);
  if (d1Trend === 'SIDEWAYS' && h4Trend === 'SIDEWAYS') {
    return noTradePayload(input.symbol, 'Market is sideways on D1/H4.', warnings, newsStatus, createdAt);
  }

  const swingL = Math.max(1, Math.floor(smc.swingLeft));
  const swingR = Math.max(1, Math.floor(smc.swingRight));
  const h4Swings = detectSwings(input.bars.h4, XAUUSD_MRPC_PERIOD_SEC.H4, swingL, swingR);
  const h1Swings = detectSwings(input.bars.h1, XAUUSD_MRPC_PERIOD_SEC.H1, swingL, swingR);
  const m15Swings = detectSwings(input.bars.m15, XAUUSD_MRPC_PERIOD_SEC.M15, swingL, swingR);
  const h4Events = detectStructure(input.bars.h4, h4Swings, XAUUSD_MRPC_PERIOD_SEC.H4);
  const h1Events = detectStructure(input.bars.h1, h1Swings, XAUUSD_MRPC_PERIOD_SEC.H1);
  const m15Events = detectStructure(input.bars.m15, m15Swings, XAUUSD_MRPC_PERIOD_SEC.M15);
  const sweeps = detectSweeps(input.bars.h1, h1Swings, XAUUSD_MRPC_PERIOD_SEC.H1);
  const fvgs = detectFairValueGaps(input.bars.m15, XAUUSD_MRPC_PERIOD_SEC.M15, smc);

  const h4Close = input.bars.h4.at(-1)!.time + XAUUSD_MRPC_PERIOD_SEC.H4;
  const h1Close = input.bars.h1.at(-1)!.time + XAUUSD_MRPC_PERIOD_SEC.H1;
  const h1Bias = confirmedBias(h1Events, h1Close);
  const h4Bias = confirmedBias(h4Events, h4Close);

  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const m5Live = input.closedCandles
    ? input.bars.m5
    : m5WithLiveFormingBar(input.bars.m5, input.bid, input.ask, nowSec);
  const momentumSide = m5MomentumSide(m5Live);
  if (!momentumSide) {
    return noTradePayload(input.symbol, 'M5 momentum + candle confirmation missing.', warnings, newsStatus, createdAt);
  }

  const structSide = resolveStructuralSide({
    h1Bias,
    h4Bias,
    d1Trend,
    h4Trend,
    h1Trend,
  });
  if (!structSide) {
    return noTradePayload(input.symbol, 'No aligned H1/H4 structure + D1/H4/H1 trend.', warnings, newsStatus, createdAt);
  }
  if (structSide !== momentumSide) {
    return noTradePayload(
      input.symbol,
      `Momentum ${momentumSide} conflicts with structure ${structSide} (no counter-trend entry).`,
      warnings,
      newsStatus,
      createdAt,
    );
  }
  const side = structSide;
  reasons.push(`Momentum and structure aligned ${side}.`);

  const m5 = m5Live.at(-1)!;

  const structure = latestStructureLabel(h1Events, side === 'BUY');
  const m15Structure = latestStructureLabel(m15Events, side === 'BUY');
  const hasStructure = (label: string) => label.includes('BOS') || label.includes('CHOCH');
  if (!hasStructure(structure) && !hasStructure(m15Structure)) {
    return noTradePayload(input.symbol, 'BOS/CHoCH required on H1 or M15.', warnings, newsStatus, createdAt);
  }
  reasons.push('BOS/CHoCH aligned on H1/M15.');

  const liquidity = liquidityTag(sweeps, side);
  const fvg = fvgTag(fvgs, side);
  if (liquidity) reasons.push(`Liquidity: ${liquidity}`);
  if (fvg) reasons.push(`FVG: ${fvg}`);

  const range = dealingRange(h4Swings, h4Close);
  const entry = side === 'BUY' ? input.ask : input.bid;
  const lowPrices = h1Swings.filter((s) => s.kind === 'LOW').slice(-3).map((s) => s.price);
  const highPrices = h1Swings.filter((s) => s.kind === 'HIGH').slice(-3).map((s) => s.price);
  const swingRef = side === 'BUY'
    ? (lowPrices.length ? Math.min(...lowPrices) : entry - 5)
    : (highPrices.length ? Math.max(...highPrices) : entry + 5);
  const atrPad = atrNow != null ? atrNow * 0.35 : 0.5;
  const stopLoss = side === 'BUY'
    ? roundPx(input.symbol, Math.min(swingRef - smc.tickSize * smc.slBufferTicks, range?.low ?? swingRef) - atrPad)
    : roundPx(input.symbol, Math.max(swingRef + smc.tickSize * smc.slBufferTicks, range?.high ?? swingRef) + atrPad);

  const risk = Math.abs(entry - stopLoss);
  if (risk <= 0) {
    return noTradePayload(input.symbol, 'Invalid stop distance.', warnings, newsStatus, createdAt);
  }

  const minRr = input.params?.minRewardMultiple ?? input.params?.rewardMultiple ?? cfg.minRiskReward;
  const rr = Math.max(minRr, cfg.minRiskReward);
  const tp1 = roundPx(input.symbol, side === 'BUY' ? entry + risk * rr : entry - risk * rr);
  const tp2 = roundPx(input.symbol, side === 'BUY' ? entry + risk * rr * 1.5 : entry - risk * rr * 1.5);
  const tp3 = roundPx(input.symbol, side === 'BUY' ? entry + risk * rr * 2 : entry - risk * rr * 2);

  const closesM5 = m5Live.map((b) => b.close);
  const rsi = rsiSeries(closesM5, 14).at(-1);
  const adx = adxSeries(input.bars.m5, 14).at(-1);
  const bb = bollingerBands(closesM5, 20, 2);

  let confidence = 0;
  if ((side === 'BUY' && (d1Trend === 'BULLISH' || h4Trend === 'BULLISH')) || (side === 'SELL' && (d1Trend === 'BEARISH' || h4Trend === 'BEARISH'))) {
    confidence += 20;
    reasons.push('Higher timeframe trend aligned.');
  }
  if (structure.includes('BOS') || structure.includes('CHOCH')) confidence += 20;
  if (liquidity) confidence += 15;
  if (fvg) confidence += 15;
  if (m5Confirm(m5, side)) confidence += 10;
  if (rsi !== null && rsi !== undefined) {
    if ((side === 'BUY' && rsi > 45 && rsi < 72) || (side === 'SELL' && rsi < 55 && rsi > 28)) confidence += 5;
  }
  if (adx !== null && adx !== undefined && adx >= 18) confidence += 5;
  const bbMid = bb.mid.at(-1);
  if (bbMid !== null && bbMid !== undefined) {
    if ((side === 'BUY' && entry >= bbMid) || (side === 'SELL' && entry <= bbMid)) confidence += 5;
  }
  if (risk > 0 && rr >= cfg.minRiskReward && spread <= cfg.maxSpread) confidence += 10;

  const minConf = input.params?.maxSpreadPoints !== undefined
    ? cfg.minConfidence
  : cfg.minConfidence;

  if (confidence < minConf) {
    warnings.push(`Confidence ${confidence} below minimum ${minConf}.`);
    return noTradePayload(input.symbol, 'Insufficient setup quality.', warnings, newsStatus, createdAt);
  }

  const setupKey = `${side}:M5:${m5.time}:${Math.round(entry * 100)}`;
  return {
    symbol: input.symbol,
    timeframe: 'M5',
    signal: side,
    confidence,
    entry: roundPx(input.symbol, entry),
    stopLoss,
    takeProfit: { tp1, tp2, tp3 },
    riskReward: rr,
    marketTrend: side === 'BUY' ? 'BULLISH' : 'BEARISH',
    marketStructure: structure,
    liquidity,
    fvg,
    newsStatus,
    reasons,
    warnings,
    createdAt,
    lifecycle: 'NEW',
    setupKey,
  };
}

function noTradePayload(
  symbol: string,
  reason: string,
  warnings: string[],
  newsStatus: string,
  createdAt: string,
): XauusdMrpcScalpStructuredSignal {
  return {
    symbol,
    timeframe: 'M5',
    signal: 'NO_TRADE',
    confidence: 0,
    entry: null,
    stopLoss: null,
    takeProfit: { tp1: null, tp2: null, tp3: null },
    riskReward: null,
    marketTrend: null,
    marketStructure: null,
    liquidity: null,
    fvg: null,
    newsStatus: newsStatus as XauusdMrpcScalpStructuredSignal['newsStatus'],
    reasons: reason ? [reason] : [],
    warnings,
    createdAt,
  };
}

/** Growth “robot”: enter on M5 momentum when flat — no full SMC gate (keeps spread + HTF veto). */
export function analyzeXauusdMrpcScalpRobotFlat(input: {
  symbol: string;
  params?: StrategyParams;
  bars: XauusdMrpcScalpBarSet;
  bid: number;
  ask: number;
  newsStatus?: XauusdMrpcScalpStructuredSignal['newsStatus'];
  slotTag: string;
  aggressiveFlat?: boolean;
  /** Optional: when set, robot only refills that side (growth mode leaves unset for both directions). */
  basketSide?: 'BUY' | 'SELL';
}): XauusdMrpcScalpStructuredSignal | null {
  const cfg = readXauusdMrpcScalpConfig();
  const spread = Math.max(0, input.ask - input.bid);
  if (spread > cfg.maxSpread * 1.25) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const m5Live = m5WithLiveFormingBar(input.bars.m5, input.bid, input.ask, nowSec);
  const mom =
    m5ImpulseSide(m5Live)
    ?? m5MomentumSide(m5Live)
    ?? m5TrendSide(m5Live);
  if (!mom) return null;
  if (input.basketSide && mom !== input.basketSide) return null;
  if (!input.aggressiveFlat) {
    const d1Trend = trendFromEma(input.bars.d1);
    const h1Trend = trendFromEma(input.bars.h1);
    if (mom === 'BUY' && d1Trend === 'BEARISH' && h1Trend === 'BEARISH') return null;
    if (mom === 'SELL' && d1Trend === 'BULLISH' && h1Trend === 'BULLISH') return null;
  }
  const m15Atr = atrSeries(input.bars.m15, 14).at(-1);
  const atrPad = m15Atr != null && m15Atr > 0 ? m15Atr * 0.5 : 0.8;
  const entry = mom === 'BUY' ? input.ask : input.bid;
  const stopLoss = mom === 'BUY'
    ? roundPx(input.symbol, entry - atrPad)
    : roundPx(input.symbol, entry + atrPad);
  const risk = Math.abs(entry - stopLoss);
  if (risk <= 0) return null;
  const rr = Math.max(cfg.minRiskReward, input.params?.minRewardMultiple ?? 1.5);
  const tp1 = roundPx(input.symbol, mom === 'BUY' ? entry + risk * rr : entry - risk * rr);
  const tp2 = roundPx(input.symbol, mom === 'BUY' ? entry + risk * rr * 1.5 : entry - risk * rr * 1.5);
  const tp3 = roundPx(input.symbol, mom === 'BUY' ? entry + risk * rr * 2 : entry - risk * rr * 2);
  const m5 = input.bars.m5.at(-1)!;
  const setupKey = `ROBOT:${mom}:M5:${m5.time}:${input.slotTag}`;
  return {
    symbol: input.symbol,
    timeframe: 'M5',
    signal: mom,
    confidence: 55,
    entry: roundPx(input.symbol, entry),
    stopLoss,
    takeProfit: { tp1, tp2, tp3 },
    riskReward: rr,
    marketTrend: mom === 'BUY' ? 'BULLISH' : 'BEARISH',
    marketStructure: 'ROBOT_M5_MOMENTUM',
    liquidity: null,
    fvg: null,
    newsStatus: input.newsStatus ?? 'UNKNOWN',
    reasons: [
      input.basketSide
        ? `Growth robot: refill slot · live M5 ${mom} (same-side top-up).`
        : `Growth robot: live M5 ${mom} (forming candle + tick).`,
    ],
    warnings: [],
    createdAt: new Date().toISOString(),
    lifecycle: 'NEW',
    setupKey,
  };
}

export function evaluateXauusdMrpcScalpRobotFlat(input: {
  symbol: string;
  params: StrategyParams;
  bars: XauusdMrpcScalpBarSet;
  bid: number;
  ask: number;
  newsStatus?: XauusdMrpcScalpStructuredSignal['newsStatus'];
  slotTag: string;
  aggressiveFlat?: boolean;
  basketSide?: 'BUY' | 'SELL';
}): LiveSignalEvaluation | null {
  const structured = analyzeXauusdMrpcScalpRobotFlat(input);
  if (!structured) return null;
  return {
    signal: structured.signal as TradeSignal,
    note: structured.reasons.join(' · '),
    alertKey: `XAUUSD_MRPC_SCALP:${structured.setupKey}`,
    entryPrice: structured.entry ?? undefined,
    stopLoss: structured.stopLoss ?? undefined,
    takeProfit: structured.takeProfit.tp2 ?? undefined,
    takeProfit1: structured.takeProfit.tp1 ?? undefined,
    takeProfit2: structured.takeProfit.tp2 ?? undefined,
    takeProfit3: structured.takeProfit.tp3 ?? undefined,
  };
}

export function evaluateXauusdMrpcScalpLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: XauusdMrpcScalpBarSet;
  bid: number;
  ask: number;
  newsStatus?: XauusdMrpcScalpStructuredSignal['newsStatus'];
}): LiveSignalEvaluation {
  const structured = analyzeXauusdMrpcScalp({ ...input, newsStatus: input.newsStatus });
  if (structured.signal === 'NO_TRADE') {
    return { signal: 'HOLD', note: structured.reasons[0] ?? 'No trade.' };
  }
  return {
    signal: structured.signal as TradeSignal,
    note: structured.reasons.join(' · ') || 'MRPC scalping setup.',
    alertKey: `XAUUSD_MRPC_SCALP:${structured.setupKey}`,
    entryPrice: structured.entry ?? undefined,
    stopLoss: structured.stopLoss ?? undefined,
    takeProfit: structured.takeProfit.tp2 ?? undefined,
    takeProfit1: structured.takeProfit.tp1 ?? undefined,
    takeProfit2: structured.takeProfit.tp2 ?? undefined,
    takeProfit3: structured.takeProfit.tp3 ?? undefined,
  };
}

/** Bars up to `time`, at most the last `limit`. */
function sliceBarsUpTo(bars: PriceBar[], time: number, limit = Infinity): PriceBar[] {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bars[middle].time <= time) low = middle + 1;
    else high = middle;
  }
  return bars.slice(Math.max(0, low - limit), low);
}

export function scanXauusdMrpcScalpSetups(
  full: XauusdMrpcScalpBarSet,
  params: StrategyParams,
  symbol: string,
  spread = 0.35,
  entrySec: number = XAUUSD_MRPC_PERIOD_SEC.M5,
  /** Only signal candles that close from here on: live needs just the last one. */
  fromSec = 0,
): XauusdMrpcScalpSetup[] {
  const setups: XauusdMrpcScalpSetup[] = [];
  const cfg = readXauusdMrpcScalpConfig();
  // As live: only candles that are closed when the signal candle closes, and about as many as live loads.
  const closedBars = (bars: PriceBar[], periodSec: number, closedAt: number) =>
    sliceBarsUpTo(bars, closedAt - periodSec, XAUUSD_MRPC_D1_BARS);
  for (let i = 80; i < full.m5.length; i += 1) {
    const t = full.m5[i].time;
    const closedAt = t + entrySec;
    if (closedAt < fromSec) continue;
    const m5 = closedBars(full.m5, entrySec, closedAt);
    // The quick check first: most candles stop here.
    if (!m5MomentumSide(m5)) continue;
    const subset: XauusdMrpcScalpBarSet = {
      d1: closedBars(full.d1, XAUUSD_MRPC_PERIOD_SEC.D1, closedAt),
      h4: closedBars(full.h4, XAUUSD_MRPC_PERIOD_SEC.H4, closedAt),
      h1: closedBars(full.h1, XAUUSD_MRPC_PERIOD_SEC.H1, closedAt),
      m15: closedBars(full.m15, XAUUSD_MRPC_PERIOD_SEC.M15, closedAt),
      m5,
      m1: closedBars(full.m1, XAUUSD_MRPC_PERIOD_SEC.M1, closedAt),
    };
    const bid = full.m5[i].close - spread / 2;
    const ask = full.m5[i].close + spread / 2;
    const structured = analyzeXauusdMrpcScalp({
      symbol,
      bars: subset,
      params,
      bid,
      ask,
      newsStatus: 'CLEAR',
      nowSec: closedAt,
      closedCandles: true,
    });
    if (structured.signal === 'NO_TRADE' || structured.entry === null || structured.stopLoss === null) continue;
    const dup = setups.some((s) => s.setupKey === structured.setupKey);
    if (dup) continue;
    const nextBar = full.m5[i + 1];
    const entryTime = nextBar?.time ?? t + entrySec;
    const entryPrice = nextBar?.open ?? structured.entry;
    setups.push({
      side: structured.signal,
      signalTime: t,
      entryTime,
      entryPrice,
      stopLoss: structured.stopLoss,
      takeProfit1: structured.takeProfit.tp1!,
      takeProfit2: structured.takeProfit.tp2!,
      takeProfit3: structured.takeProfit.tp3!,
      confidence: structured.confidence,
      riskReward: structured.riskReward ?? cfg.minRiskReward,
      marketTrend: structured.marketTrend ?? '',
      marketStructure: structured.marketStructure ?? '',
      liquidity: structured.liquidity ?? '',
      fvg: structured.fvg ?? '',
      reasons: structured.reasons,
      warnings: structured.warnings,
      setupKey: structured.setupKey ?? `${structured.signal}:${t}`,
    });
  }
  return setups.sort((a, b) => a.entryTime - b.entryTime);
}

export function xauusdMrpcScalpSetupsToRaw(
  symbol: string,
  setups: XauusdMrpcScalpSetup[],
  bars: PriceBar[],
) {
  return setups.map((s) => ({
    time: s.entryTime,
    side: s.side,
    entry: s.entryPrice,
    stopLoss: s.stopLoss,
    tp1: s.takeProfit1,
    tp2: s.takeProfit2,
    tp3: s.takeProfit3,
    timeframe: 'M5',
    bars,
    entryAtBarOpen: true,
    reason: s.reasons.join(' · '),
  }));
}

export function simulateXauusdMrpcScalpLadder(
  setup: XauusdMrpcScalpSetup,
  bars: PriceBar[],
  symbol: string,
): BacktestTrade & { tp1Hit: boolean; tp2Hit: boolean; tp3Hit: boolean; slHit: boolean } {
  const outcome = simulateHalfProfitTrail(
    {
      side: setup.side,
      time: setup.entryTime,
      entryPrice: setup.entryPrice,
      stopLoss: setup.stopLoss,
      takeProfit1: setup.takeProfit1,
      takeProfit2: setup.takeProfit2,
      takeProfit3: setup.takeProfit3,
    },
    bars,
    { symbol, peakLockPct: 50, entryTime: setup.entryTime },
  );
  const points = setup.side === 'BUY'
    ? outcome.exitPrice - setup.entryPrice
    : setup.entryPrice - outcome.exitPrice;
  return {
    side: setup.side,
    entryTime: setup.entryTime,
    entryPrice: setup.entryPrice,
    exitTime: outcome.exitTime,
    exitPrice: outcome.exitPrice,
    points,
    tp1Hit: outcome.tp1Hit,
    tp2Hit: outcome.tp2Hit,
    tp3Hit: outcome.tp3Hit,
    slHit: outcome.exit === 'STOP_LOSS',
  };
}

export function buildXauusdMrpcScalpBacktestReport(
  trades: ReturnType<typeof simulateXauusdMrpcScalpLadder>[],
  spreadPoints: number,
  commissionPointsPerTrade: number,
): XauusdMrpcScalpBacktestReport {
  const cost = spreadPoints + commissionPointsPerTrade;
  const net = trades.map((t) => t.points - cost);
  const wins = net.filter((p) => p > 0).length;
  const losses = net.filter((p) => p <= 0).length;
  const grossWin = net.filter((p) => p > 0).reduce((a, b) => a + b, 0);
  const grossLoss = Math.abs(net.filter((p) => p <= 0).reduce((a, b) => a + b, 0));
  let peak = 0;
  let equity = 0;
  let maxDd = 0;
  for (const p of net) {
    equity += p;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  const total = trades.length;
  return {
    totalTrades: total,
    winningTrades: wins,
    losingTrades: losses,
    winRate: total ? (wins / total) * 100 : 0,
    netProfit: net.reduce((a, b) => a + b, 0),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0,
    maxDrawdown: maxDd,
    averageRiskReward: trades.length
      ? trades.reduce((a, t) => a + Math.abs(t.points) / Math.max(0.01, Math.abs(t.entryPrice - (t.side === 'BUY' ? t.entryPrice - 1 : t.entryPrice + 1))), 0) / trades.length
      : 0,
    tp1HitRate: total ? (trades.filter((t) => t.tp1Hit).length / total) * 100 : 0,
    tp2HitRate: total ? (trades.filter((t) => t.tp2Hit).length / total) * 100 : 0,
    tp3HitRate: total ? (trades.filter((t) => t.tp3Hit).length / total) * 100 : 0,
    slHitRate: total ? (trades.filter((t) => t.slHit).length / total) * 100 : 0,
  };
}