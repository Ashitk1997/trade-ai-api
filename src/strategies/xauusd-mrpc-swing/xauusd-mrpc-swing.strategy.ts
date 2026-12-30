import { priceDigits } from '../chart-trade-levels.util';
import { applyGlobalMaxStopLoss } from '../stop-loss-cap.util';
import {
  confirmedBias,
  dealingRange,
  detectFairValueGaps,
  detectStructure,
  detectSweeps,
  detectSwings,
} from '../smc/smc-detect';
import type { SmcDirection } from '../smc/smc.types';
import { resolveSmcParams } from '../smc/smc-gold.strategy';
import { LiveSignalEvaluation, PriceBar, StrategyParams, TradeSignal } from '../strategy.types';
import { readXauusdMrpcSwingConfig } from './xauusd-mrpc-swing.config';
import {
  MrpcSwingEntryTf,
  XAUUSD_MRPC_SWING_H4_ID,
  XAUUSD_MRPC_SWING_ID,
} from '../xauusd-mrpc-family.util';
import { adxSeries, atrSeries, emaSeries, rsiSeries } from '../xauusd-mrpc-scalp/xauusd-mrpc-scalp.indicators';
import {
  OTHER_FRAME_BARS,
  simulateXauusdMrpcScalpLadder,
} from '../xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import {
  XAUUSD_MRPC_PERIOD_SEC,
  XauusdMrpcScalpBarSet,
  XauusdMrpcScalpSetup,
  XauusdMrpcScalpStructuredSignal,
} from '../xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';

export { XAUUSD_MRPC_SWING_ID, XAUUSD_MRPC_SWING_H4_ID };
export type { MrpcSwingEntryTf };

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

function trendFromEma(bars: PriceBar[]): 'BULLISH' | 'BEARISH' | 'SIDEWAYS' {
  if (bars.length < 50) return 'SIDEWAYS';
  const closes = bars.map((b) => b.close);
  const e9 = emaSeries(closes, 9);
  const e20 = emaSeries(closes, 20);
  const e50 = emaSeries(closes, 50);
  const i = bars.length - 1;
  const e200 = bars.length >= 200 ? emaSeries(closes, 200).at(i) : null;
  const bull = e9[i]! > e20[i]! && e20[i]! > e50[i]!
    && (e200 != null ? closes[i] > e200 : closes[i] > e20[i]!);
  const bear = e9[i]! < e20[i]! && e20[i]! < e50[i]!
    && (e200 != null ? closes[i] < e200 : closes[i] < e20[i]!);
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

function barConfirm(bar: PriceBar, side: 'BUY' | 'SELL', minBodyRatio = 0.35): boolean {
  const body = Math.abs(bar.close - bar.open);
  const range = bar.high - bar.low;
  if (range <= 0) return false;
  const ratio = body / range;
  if (side === 'BUY') return bar.close > bar.open && ratio >= minBodyRatio;
  return bar.close < bar.open && ratio >= minBodyRatio;
}

export function h4WithLiveFormingBar(
  completedH4: PriceBar[],
  bid: number,
  ask: number,
  nowSec = Math.floor(Date.now() / 1000),
): PriceBar[] {
  if (completedH4.length === 0) return completedH4;
  const period = XAUUSD_MRPC_PERIOD_SEC.H4;
  const prev = completedH4.at(-1)!;
  const mid = (bid + ask) / 2;
  const formingOpen = prev.time + period;
  const forming: PriceBar = {
    time: formingOpen,
    open: prev.close,
    high: Math.max(prev.close, prev.high, mid, ask),
    low: Math.min(prev.close, prev.low, mid, bid),
    close: mid,
  };
  if (nowSec < formingOpen) return completedH4;
  return [...completedH4, forming];
}

export function h1WithLiveFormingBar(
  completedH1: PriceBar[],
  bid: number,
  ask: number,
  nowSec = Math.floor(Date.now() / 1000),
): PriceBar[] {
  if (completedH1.length === 0) return completedH1;
  const period = XAUUSD_MRPC_PERIOD_SEC.H1;
  const prev = completedH1.at(-1)!;
  const mid = (bid + ask) / 2;
  const formingOpen = prev.time + period;
  const forming: PriceBar = {
    time: formingOpen,
    open: prev.close,
    high: Math.max(prev.close, prev.high, mid, ask),
    low: Math.min(prev.close, prev.low, mid, bid),
    close: mid,
  };
  if (nowSec < formingOpen) return completedH1;
  return [...completedH1, forming];
}

function h4MomentumSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 20) return null;
  const h4 = bars.at(-1);
  if (!h4) return null;
  const closes = bars.map((b) => b.close);
  const e9 = emaSeries(closes, 9);
  const e20 = emaSeries(closes, 20);
  const i = bars.length - 1;
  const rising = closes[i] > closes[i - 1] && closes[i - 1] >= closes[i - 2];
  const falling = closes[i] < closes[i - 1] && closes[i - 1] <= closes[i - 2];
  const bull = e9[i]! > e20[i]! && closes[i] > e9[i]! && rising && barConfirm(h4, 'BUY');
  const bear = e9[i]! < e20[i]! && closes[i] < e9[i]! && falling && barConfirm(h4, 'SELL');
  if (bull) return 'BUY';
  if (bear) return 'SELL';
  return null;
}

function h4ImpulseSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 15) return null;
  const h4 = bars.at(-1)!;
  const closes = bars.map((b) => b.close);
  const e9 = emaSeries(closes, 9);
  const e20 = emaSeries(closes, 20);
  const i = bars.length - 1;
  if (e9[i]! > e20[i]! && h4.close >= h4.open) return 'BUY';
  if (e9[i]! < e20[i]! && h4.close <= h4.open) return 'SELL';
  return null;
}

function h4TrendSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 20) return null;
  const closes = bars.map((b) => b.close);
  const e20 = emaSeries(closes, 20).at(-1);
  if (e20 === null || e20 === undefined) return null;
  const h4 = bars.at(-1)!;
  if (h4.close > e20) return 'BUY';
  if (h4.close < e20) return 'SELL';
  return null;
}

function resolveH4TradeSide(h4Live: PriceBar[]): 'BUY' | 'SELL' | null {
  return h4ImpulseSide(h4Live) ?? h4MomentumSide(h4Live) ?? h4TrendSide(h4Live);
}

function h1MomentumSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 25) return null;
  const h1 = bars.at(-1);
  if (!h1) return null;
  const closes = bars.map((b) => b.close);
  const e9 = emaSeries(closes, 9);
  const e20 = emaSeries(closes, 20);
  const i = bars.length - 1;
  const rising = closes[i] > closes[i - 1] && closes[i - 1] >= closes[i - 2];
  const falling = closes[i] < closes[i - 1] && closes[i - 1] <= closes[i - 2];
  const bull = e9[i]! > e20[i]! && closes[i] > e9[i]! && rising && barConfirm(h1, 'BUY');
  const bear = e9[i]! < e20[i]! && closes[i] < e9[i]! && falling && barConfirm(h1, 'SELL');
  if (bull) return 'BUY';
  if (bear) return 'SELL';
  return null;
}

function h1ImpulseSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 20) return null;
  const h1 = bars.at(-1)!;
  const closes = bars.map((b) => b.close);
  const e9 = emaSeries(closes, 9);
  const e20 = emaSeries(closes, 20);
  const i = bars.length - 1;
  if (e9[i]! > e20[i]! && h1.close >= h1.open) return 'BUY';
  if (e9[i]! < e20[i]! && h1.close <= h1.open) return 'SELL';
  return null;
}

function h1TrendSide(bars: PriceBar[]): 'BUY' | 'SELL' | null {
  if (bars.length < 21) return null;
  const closes = bars.map((b) => b.close);
  const e20 = emaSeries(closes, 20).at(-1);
  if (e20 === null || e20 === undefined) return null;
  const h1 = bars.at(-1)!;
  if (h1.close > e20) return 'BUY';
  if (h1.close < e20) return 'SELL';
  return null;
}

function resolveH1TradeSide(h1Live: PriceBar[]): 'BUY' | 'SELL' | null {
  return h1ImpulseSide(h1Live) ?? h1MomentumSide(h1Live) ?? h1TrendSide(h1Live);
}

function entryLiveBars(
  entryTf: MrpcSwingEntryTf,
  bars: XauusdMrpcScalpBarSet,
  bid: number,
  ask: number,
  historicalScan: boolean | undefined,
  nowSec: number,
): PriceBar[] {
  if (historicalScan) return entryTf === 'H4' ? bars.h4 : bars.h1;
  return entryTf === 'H4'
    ? h4WithLiveFormingBar(bars.h4, bid, ask, nowSec)
    : h1WithLiveFormingBar(bars.h1, bid, ask, nowSec);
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

function noTradePayload(
  symbol: string,
  reason: string,
  warnings: string[],
  newsStatus: string,
  createdAt: string,
  timeframe: MrpcSwingEntryTf = 'H1',
): XauusdMrpcScalpStructuredSignal {
  return {
    symbol,
    timeframe,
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

export function analyzeXauusdMrpcSwing(input: {
  symbol: string;
  bars: XauusdMrpcScalpBarSet;
  params?: StrategyParams;
  bid: number;
  ask: number;
  newsStatus?: 'CLEAR' | 'BLOCKED' | 'WARNING' | 'UNKNOWN';
  nowSec?: number;
  /** Backtest/chart scan — slightly looser gates so historical runs show setups. */
  historicalScan?: boolean;
  entryTf?: MrpcSwingEntryTf;
  /** Length of the candles in the entry frame (`bars.h1` or `bars.h4`), when a backtest puts another timeframe there. */
  entrySec?: number;
}): XauusdMrpcScalpStructuredSignal {
  const entryTf = input.entryTf ?? 'H1';
  const cfg = readXauusdMrpcSwingConfig();
  const h4Sec = (entryTf === 'H4' && input.entrySec) || XAUUSD_MRPC_PERIOD_SEC.H4;
  const h1Sec = (entryTf === 'H1' && input.entrySec) || XAUUSD_MRPC_PERIOD_SEC.H1;
  const smc = resolveSmcParams(input.params);
  const spread = Math.max(0, input.ask - input.bid);
  const warnings: string[] = [];
  const reasons: string[] = [];
  const createdAt = new Date((input.nowSec ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
  const newsStatus = input.newsStatus ?? 'UNKNOWN';
  const noTrade = (reason: string) =>
    noTradePayload(input.symbol, reason, warnings, newsStatus, createdAt, entryTf);

  const minBars = input.historicalScan
    ? input.bars.h4.length >= 12 && input.bars.h1.length >= 25 && input.bars.m15.length >= 20
    : input.bars.h4.length >= 20 && input.bars.h1.length >= 40 && input.bars.m15.length >= 50;
  if (!minBars) {
    return noTrade('Missing swing history (D1/H4/H1/M15).');
  }

  if (spread > cfg.maxSpread) {
    warnings.push(`Spread ${spread.toFixed(2)} exceeds max ${cfg.maxSpread}.`);
    return noTrade('Spread filter');
  }

  const h4Atr = atrSeries(input.bars.h4, 14);
  const atrNow = h4Atr.at(-1);
  const atrAvg = h4Atr.slice(-20).filter((v): v is number => v !== null);
  const atrMean = atrAvg.length ? atrAvg.reduce((a, b) => a + b, 0) / atrAvg.length : null;
  if (
    !input.historicalScan
    && atrNow != null
    && atrMean !== null
    && atrMean > 0
    && atrNow / atrMean > cfg.atrVolatilityCap
  ) {
    warnings.push('H4 ATR volatility unusually high.');
    return noTrade('Volatility filter');
  }

  if (cfg.newsFilterEnabled && newsStatus === 'BLOCKED') {
    warnings.push('High-impact USD news window.');
    return noTrade('News filter');
  }

  const d1Trend = trendFromEma(input.bars.d1);
  const h4Trend = trendFromEma(input.bars.h4);
  const h1Trend = trendFromEma(input.bars.h1);
  const allSideways = d1Trend === 'SIDEWAYS' && h4Trend === 'SIDEWAYS' && h1Trend === 'SIDEWAYS';
  if (allSideways && !input.historicalScan) {
    return noTrade('Market is sideways on D1/H4 for swing.');
  }
  if (allSideways && input.historicalScan) {
    return noTrade('No trend on D1/H4/H1 for swing scan.');
  }

  const swingL = Math.max(1, Math.floor(smc.swingLeft));
  const swingR = Math.max(1, Math.floor(smc.swingRight));
  const h4Swings = detectSwings(input.bars.h4, h4Sec, swingL, swingR);
  const h1Swings = detectSwings(input.bars.h1, h1Sec, swingL, swingR);
  const m15Swings = detectSwings(input.bars.m15, XAUUSD_MRPC_PERIOD_SEC.M15, swingL, swingR);
  const h4Events = detectStructure(input.bars.h4, h4Swings, h4Sec);
  const h1Events = detectStructure(input.bars.h1, h1Swings, h1Sec);
  const m15Events = detectStructure(input.bars.m15, m15Swings, XAUUSD_MRPC_PERIOD_SEC.M15);
  const entrySweepBars = entryTf === 'H4' ? input.bars.h4 : input.bars.h1;
  const entrySwingsRef = entryTf === 'H4' ? h4Swings : h1Swings;
  const entryEvents = entryTf === 'H4' ? h4Events : h1Events;
  const sweeps = detectSweeps(entrySweepBars, entrySwingsRef, entryTf === 'H4' ? h4Sec : h1Sec);
  const fvgs = detectFairValueGaps(input.bars.m15, XAUUSD_MRPC_PERIOD_SEC.M15, smc);

  const h4Close = input.bars.h4.at(-1)!.time + h4Sec;
  const h1Close = input.bars.h1.at(-1)!.time + h1Sec;
  const h4Bias = confirmedBias(h4Events, h4Close);
  const h1Bias = confirmedBias(h1Events, h1Close);

  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const entryLive = entryLiveBars(entryTf, input.bars, input.bid, input.ask, input.historicalScan, nowSec);
  const entryBarTfLabel = entryTf;

  let side: 'BUY' | 'SELL' | null = null;
  if (input.historicalScan) {
    const buyVote = trendVote([d1Trend, h4Trend, h1Trend], 'BUY');
    const sellVote = trendVote([d1Trend, h4Trend, h1Trend], 'SELL');
    const entryTrend = entryTf === 'H4' ? h4Trend : h1Trend;
    if (buyVote >= 1 && buyVote > sellVote) side = 'BUY';
    else if (sellVote >= 1 && sellVote > buyVote) side = 'SELL';
    else if (buyVote === sellVote && buyVote >= 1) {
      side = entryTrend === 'BULLISH' ? 'BUY' : entryTrend === 'BEARISH' ? 'SELL' : null;
    }
    if (!side) {
      return noTrade('No MTF trend vote for swing backtest.');
    }
    reasons.push(`Backtest: MTF trend aligned ${side}.`);
  } else {
    const momentumSide = entryTf === 'H4' ? resolveH4TradeSide(entryLive) : resolveH1TradeSide(entryLive);
    if (!momentumSide) {
      return noTrade(`${entryBarTfLabel} momentum / EMA alignment missing.`);
    }
    const structSide = resolveStructuralSide({
      h1Bias,
      h4Bias,
      d1Trend,
      h4Trend,
      h1Trend,
    });
    if (!structSide) {
      return noTrade('No aligned H1/H4 structure + trend for swing.');
    }
    if (structSide !== momentumSide) {
      return noTrade(`${entryBarTfLabel} momentum ${momentumSide} conflicts with structure ${structSide}.`);
    }
    side = structSide;
    reasons.push(`${entryBarTfLabel} momentum and H4/H1 structure aligned ${side}.`);
  }

  const structure = latestStructureLabel(entryEvents, side === 'BUY');
  const altStructure = entryTf === 'H4'
    ? latestStructureLabel(h1Events, side === 'BUY')
    : latestStructureLabel(m15Events, side === 'BUY');
  const m15Structure = latestStructureLabel(m15Events, side === 'BUY');
  const hasStructure = (label: string) => label.includes('BOS') || label.includes('CHOCH');
  const bosOk = hasStructure(structure) || hasStructure(altStructure) || hasStructure(m15Structure);
  if (!bosOk && !input.historicalScan) {
    return noTrade(`BOS/CHoCH required on ${entryBarTfLabel} or M15.`);
  }
  if (bosOk) {
    reasons.push(`BOS/CHoCH on ${entryTf === 'H4' ? 'H4/H1' : 'H1'}/M15.`);
  } else if (input.historicalScan) {
    reasons.push(`Historical scan: trend + ${entryBarTfLabel} confirm without fresh BOS.`);
  }

  const liquidity = liquidityTag(sweeps, side);
  const fvg = fvgTag(fvgs, side);
  if (liquidity) reasons.push(`Liquidity: ${liquidity}`);
  if (fvg) reasons.push(`FVG: ${fvg}`);

  const range = dealingRange(h4Swings, h4Close);
  const entry = side === 'BUY' ? input.ask : input.bid;
  const lowPrices = entrySwingsRef.filter((s) => s.kind === 'LOW').slice(-3).map((s) => s.price);
  const highPrices = entrySwingsRef.filter((s) => s.kind === 'HIGH').slice(-3).map((s) => s.price);
  const swingRef = side === 'BUY'
    ? (lowPrices.length ? Math.min(...lowPrices) : entry - 12)
    : (highPrices.length ? Math.max(...highPrices) : entry + 12);
  const atrPad = atrNow != null ? atrNow * 0.45 : 1.0;
  let stopLoss = side === 'BUY'
    ? roundPx(input.symbol, Math.min(swingRef - smc.tickSize * smc.slBufferTicks, range?.low ?? swingRef) - atrPad)
    : roundPx(input.symbol, Math.max(swingRef + smc.tickSize * smc.slBufferTicks, range?.high ?? swingRef) + atrPad);
  const maxSlPts = input.params?.stopLossPoints ?? 10;
  stopLoss = applyGlobalMaxStopLoss(input.symbol, side, entry, stopLoss, maxSlPts);

  const risk = Math.abs(entry - stopLoss);
  if (risk <= 0) {
    return noTrade('Invalid stop distance.');
  }

  const minRr = input.params?.minRewardMultiple ?? input.params?.rewardMultiple ?? cfg.minRiskReward;
  const rr = Math.max(minRr, cfg.minRiskReward);
  const tp1 = roundPx(input.symbol, side === 'BUY' ? entry + risk * rr : entry - risk * rr);
  const tp2 = roundPx(input.symbol, side === 'BUY' ? entry + risk * rr * 1.75 : entry - risk * rr * 1.75);
  const tp3 = roundPx(input.symbol, side === 'BUY' ? entry + risk * rr * 2.5 : entry - risk * rr * 2.5);

  const closesEntry = entryLive.map((b) => b.close);
  const rsi = rsiSeries(closesEntry, 14).at(-1);
  const adx = adxSeries(entrySweepBars, 14).at(-1);
  const entryBar = entryLive.at(-1)!;

  let confidence = 0;
  if (input.historicalScan) {
    confidence += 30;
    if ((side === 'BUY' && h4Trend === 'BULLISH') || (side === 'SELL' && h4Trend === 'BEARISH')) confidence += 15;
    if ((side === 'BUY' && h1Trend === 'BULLISH') || (side === 'SELL' && h1Trend === 'BEARISH')) confidence += 10;
  }
  if ((side === 'BUY' && d1Trend === 'BULLISH') || (side === 'SELL' && d1Trend === 'BEARISH')) {
    confidence += 25;
    reasons.push('D1 trend aligned.');
  }
  if (structure.includes('BOS') || structure.includes('CHOCH')) confidence += 20;
  if (liquidity) confidence += 15;
  if (fvg) confidence += 15;
  if (barConfirm(entryBar, side)) confidence += 10;
  if (rsi !== null && rsi !== undefined) {
    if ((side === 'BUY' && rsi > 42 && rsi < 70) || (side === 'SELL' && rsi < 58 && rsi > 30)) confidence += 5;
  }
  if (adx !== null && adx !== undefined && adx >= 16) confidence += 5;
  if (risk > 0 && rr >= cfg.minRiskReward && spread <= cfg.maxSpread) confidence += 10;

  const minConf = input.historicalScan ? 25 : cfg.minConfidence;
  if (confidence < minConf) {
    warnings.push(`Confidence ${confidence} below minimum ${minConf}.`);
    return noTrade('Insufficient swing setup quality.');
  }

  const setupKey = `${side}:${entryTf}:${entryBar.time}:${Math.round(entry * 100)}`;
  return {
    symbol: input.symbol,
    timeframe: entryTf,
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

function evaluateSwingLive(
  input: {
    symbol: string;
    params: StrategyParams;
    bars: XauusdMrpcScalpBarSet;
    bid: number;
    ask: number;
    newsStatus?: XauusdMrpcScalpStructuredSignal['newsStatus'];
  },
  entryTf: MrpcSwingEntryTf,
  strategyId: typeof XAUUSD_MRPC_SWING_ID | typeof XAUUSD_MRPC_SWING_H4_ID,
): LiveSignalEvaluation {
  const structured = analyzeXauusdMrpcSwing({ ...input, newsStatus: input.newsStatus, entryTf });
  if (structured.signal === 'NO_TRADE') {
    return { signal: 'HOLD', note: structured.reasons[0] ?? 'No swing trade.' };
  }
  return {
    signal: structured.signal as TradeSignal,
    note: structured.reasons.join(' · ') || 'MRPC swing setup.',
    alertKey: `${strategyId}:${structured.setupKey}`,
    entryPrice: structured.entry ?? undefined,
    stopLoss: structured.stopLoss ?? undefined,
    takeProfit: structured.takeProfit.tp2 ?? undefined,
    takeProfit1: structured.takeProfit.tp1 ?? undefined,
    takeProfit2: structured.takeProfit.tp2 ?? undefined,
    takeProfit3: structured.takeProfit.tp3 ?? undefined,
  };
}

export function evaluateXauusdMrpcSwingLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: XauusdMrpcScalpBarSet;
  bid: number;
  ask: number;
  newsStatus?: XauusdMrpcScalpStructuredSignal['newsStatus'];
}): LiveSignalEvaluation {
  return evaluateSwingLive(input, 'H1', XAUUSD_MRPC_SWING_ID);
}

export function evaluateXauusdMrpcSwingH4Live(input: {
  symbol: string;
  params: StrategyParams;
  bars: XauusdMrpcScalpBarSet;
  bid: number;
  ask: number;
  newsStatus?: XauusdMrpcScalpStructuredSignal['newsStatus'];
}): LiveSignalEvaluation {
  return evaluateSwingLive(input, 'H4', XAUUSD_MRPC_SWING_H4_ID);
}

/**
 * Telegram add-on: live-grade swing only (BOS + structure + confidence gates).
 * No loose closed-bar backtest scan — avoids continuous weak alerts.
 */
export function evaluateMrpcSwingTelegramWatch(input: {
  strategyId: typeof XAUUSD_MRPC_SWING_ID | typeof XAUUSD_MRPC_SWING_H4_ID;
  symbol: string;
  params: StrategyParams;
  bars: XauusdMrpcScalpBarSet;
  bid: number;
  ask: number;
  newsStatus?: XauusdMrpcScalpStructuredSignal['newsStatus'];
  lastTelegramBarScanTime?: number;
}): LiveSignalEvaluation & { barScanTime?: number } {
  const entryTf: MrpcSwingEntryTf = input.strategyId === XAUUSD_MRPC_SWING_H4_ID ? 'H4' : 'H1';
  const live = evaluateSwingLive(input, entryTf, input.strategyId);
  return { ...live, barScanTime: input.lastTelegramBarScanTime };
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

export function scanXauusdMrpcSwingSetups(
  full: XauusdMrpcScalpBarSet,
  params: StrategyParams,
  symbol: string,
  spread = 0.35,
  range?: { fromSec?: number; toSec?: number },
  entryTf: MrpcSwingEntryTf = 'H1',
  entrySec?: number,
): XauusdMrpcScalpSetup[] {
  const setups: XauusdMrpcScalpSetup[] = [];
  const cfg = readXauusdMrpcSwingConfig();
  const entryBars = entryTf === 'H4' ? full.h4 : full.h1;
  const ownSec = entryTf === 'H4' ? XAUUSD_MRPC_PERIOD_SEC.H4 : XAUUSD_MRPC_PERIOD_SEC.H1;
  const periodSec = entrySec ?? ownSec;
  const limit = periodSec === ownSec ? undefined : OTHER_FRAME_BARS;
  const minStart = entryTf === 'H4' ? 15 : 25;
  if (entryBars.length <= minStart) return [];
  const startIdx = Math.max(minStart, Math.min(entryTf === 'H4' ? 30 : 50, entryBars.length - 2));
  const step = 1;
  for (let i = startIdx; i < entryBars.length; i += step) {
    const t = entryBars[i].time;
    const sliceClose = t + periodSec;
    const nextBar = entryBars[i + 1];
    const entryTime = nextBar?.time ?? sliceClose;
    if (range?.fromSec && entryTime < range.fromSec) continue;
    if (range?.toSec && t > range.toSec) continue;
    // As live: only candles that are closed when the signal candle closes.
    const closed = (bars: PriceBar[], sec: number) => sliceBarsUpTo(bars, sliceClose - sec, limit);
    const subset: XauusdMrpcScalpBarSet = {
      d1: closed(full.d1, XAUUSD_MRPC_PERIOD_SEC.D1),
      h4: closed(full.h4, entryTf === 'H4' ? periodSec : XAUUSD_MRPC_PERIOD_SEC.H4),
      h1: closed(full.h1, entryTf === 'H1' ? periodSec : XAUUSD_MRPC_PERIOD_SEC.H1),
      m15: closed(full.m15, XAUUSD_MRPC_PERIOD_SEC.M15),
      m5: closed(full.m5, XAUUSD_MRPC_PERIOD_SEC.M5),
      m1: closed(full.m1, XAUUSD_MRPC_PERIOD_SEC.M1),
    };
    const bid = entryBars[i].close - spread / 2;
    const ask = entryBars[i].close + spread / 2;
    const structured = analyzeXauusdMrpcSwing({
      symbol,
      bars: subset,
      params,
      bid,
      ask,
      newsStatus: 'CLEAR',
      nowSec: sliceClose,
      historicalScan: true,
      entryTf,
      entrySec: periodSec,
    });
    if (structured.signal === 'NO_TRADE' || structured.entry === null || structured.stopLoss === null) continue;
    const dup = setups.some((s) => s.setupKey === structured.setupKey);
    if (dup) continue;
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

export function xauusdMrpcSwingSetupsToRaw(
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
    timeframe: 'H1',
    bars,
    entryAtBarOpen: true,
    reason: s.reasons.join(' · '),
  }));
}

export function simulateXauusdMrpcSwingLadder(
  setup: XauusdMrpcScalpSetup,
  bars: PriceBar[],
  symbol: string,
) {
  return simulateXauusdMrpcScalpLadder(setup, bars, symbol);
}