import { isGoldScalpStrategyId } from './gold-scalp-family.util';
import { loadGoldScalpH1BarSet } from './gold-scalping-h1.strategy';
import { loadGoldScalpM5BarSet } from './gold-scalping-m5.strategy';
import { loadGoldScalpBarSet } from './gold-scalping.strategy';
import { loadSweepBarSet } from './liquidity-sweep.strategy';
import { loadMtfTrendBarSet, MTF_LIVE_MAX_M5_BARS } from './mtf-trend-following.strategy';
import { loadPdFvgFibVpBarSet } from './pd-fvg-fib-vp.strategy';
import { GOLD_EMA_ID, GOLD_EMA_LIVE_BARS } from './gold-ema.strategy';
import { ICHIMOKU_LIVE_BARS } from './ichimoku-cloud.live';
import { FVG_IFVG_ID, FVG_LIVE_BARS } from './fvg/fvg-ifvg.strategy';
import { loadSmcBarSet } from './smc/smc-gold.strategy';
import { isSmcGoldStrategy } from './smc/smc-strategy.util';
import { usesSharedEntry } from './shared-exit';
import { evaluateSharedLive } from './shared-live';
import { evaluateLiveSignal } from './strategy-runner';
import { LiveSignalEvaluation, PriceBar, StrategyId, StrategyParams, usesPdDayBars } from './strategy.types';
import { isXauusdMrpcStrategyId, isXauusdMrpcSwingStrategyId, mrpcSwingDisplayBars } from './xauusd-mrpc-family.util';
import { evaluateXauusdMrpcScalpLive, loadXauusdMrpcScalpBarSet } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import { readXauusdMrpcScalpConfig } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.config';
import type { XauusdMrpcScalpStructuredSignal } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';
import { evaluateXauusdMrpcSwingH4Live, evaluateXauusdMrpcSwingLive } from './xauusd-mrpc-swing/xauusd-mrpc-swing.strategy';

/** Candles of the symbol: newest last (the forming candle included, as MT5 gives them). */
export type LiveBarLoader = (timeframe: number, maxBars: number) => Promise<PriceBar[]>;

export type LiveStrategyEvaluationInput = {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  params: StrategyParams;
  tick: { bid: number; ask: number };
  referenceAsk?: number;
  load: LiveBarLoader;
  /** Capital growth mode trades by its own rules, not by those of the backtest. */
  capitalGrowth?: boolean;
  /** XAUUSD MRPC strategies only; CLEAR when not given. */
  newsStatus?: () => Promise<XauusdMrpcScalpStructuredSignal['newsStatus']>;
};

export type LiveStrategyEvaluationResult = {
  evaluation: LiveSignalEvaluation;
  /** The strategy's main candles, for callers that keep a record of them. */
  bars?: PriceBar[];
  emaBars?: { m5: PriceBar[]; m15: PriceBar[] };
};

/**
 * Loads the candles a strategy needs and evaluates it on the newest one: the same steps for AI auto trade and the
 * forex Telegram alerts, so both see the same signal.
 */
export async function evaluateStrategyLive(input: LiveStrategyEvaluationInput): Promise<LiveStrategyEvaluationResult> {
  const { strategyId, symbol, timeframe, params, tick, load } = input;
  if (usesSharedEntry(strategyId) && !input.capitalGrowth) {
    const result = await evaluateSharedLive({ strategyId, symbol, timeframe, params, bid: tick.bid, load });
    if (result.evaluation.signal === 'HOLD' || !isXauusdMrpcStrategyId(strategyId) || !input.newsStatus) return result;
    // The backtest knows no news; live keeps the news stop of the MRPC strategies.
    return readXauusdMrpcScalpConfig().newsFilterEnabled && (await input.newsStatus()) === 'BLOCKED'
      ? { ...result, evaluation: { signal: 'HOLD', note: 'High-impact news: no new entry now.' } }
      : result;
  }
  let bars: PriceBar[] | undefined;
  let smcBars;
  let sweepBars;
  let emaBars: { m5: PriceBar[]; m15: PriceBar[] } | undefined;
  let goldScalpBars;
  let goldScalpH1Bars;
  let goldScalpM5Bars;
  if (isSmcGoldStrategy(strategyId)) {
    smcBars = await loadSmcBarSet(load);
  } else if (strategyId === 'LIQUIDITY_SWEEP') {
    sweepBars = await loadSweepBarSet(load);
    bars = await load(timeframe, 300);
  } else if (strategyId === 'GOLD_SCALP_H1') {
    goldScalpH1Bars = await loadGoldScalpH1BarSet(load);
    bars = goldScalpH1Bars.h1;
  } else if (strategyId === 'GOLD_SCALP_M5') {
    goldScalpM5Bars = await loadGoldScalpM5BarSet(load);
    bars = goldScalpM5Bars.m5;
  } else if (isGoldScalpStrategyId(strategyId)) {
    goldScalpBars = await loadGoldScalpBarSet(load);
    bars = goldScalpBars.h4;
  } else if (strategyId === 'MTF_TREND_FOLLOWING') {
    const mtfTrendBars = await loadMtfTrendBarSet(load, MTF_LIVE_MAX_M5_BARS);
    bars = mtfTrendBars.m5;
    return {
      bars,
      evaluation: evaluateLiveSignal({ strategyId, params, symbol, ask: tick.ask, bid: tick.bid, bars: mtfTrendBars.m5, mtfTrendBars }),
    };
  } else if (strategyId === 'SMART_SR_BREAKOUT') {
    const mtfTrendBars = await loadMtfTrendBarSet(load, MTF_LIVE_MAX_M5_BARS);
    const chartTf = timeframe > 0 ? timeframe : 15;
    bars = chartTf === 5 ? mtfTrendBars.m5 : mtfTrendBars.m15;
    return {
      bars,
      evaluation: evaluateLiveSignal({
        strategyId, params, symbol, ask: tick.ask, bid: tick.bid, bars, mtfTrendBars, sweepTimeframe: chartTf,
      }),
    };
  } else if (usesPdDayBars(strategyId)) {
    const pdBars = await loadPdFvgFibVpBarSet(load);
    bars = pdBars.m15;
    return {
      bars,
      evaluation: evaluateLiveSignal({
        strategyId, params, symbol, ask: tick.ask, bid: tick.bid, referenceAsk: input.referenceAsk, bars: pdBars.m15, d1Bars: pdBars.d1,
      }),
    };
  } else if (isXauusdMrpcStrategyId(strategyId)) {
    const xauusdMrpcScalpBars = await loadXauusdMrpcScalpBarSet(load);
    bars = isXauusdMrpcSwingStrategyId(strategyId)
      ? mrpcSwingDisplayBars(xauusdMrpcScalpBars, strategyId)
      : xauusdMrpcScalpBars.m5;
    const newsStatus = input.newsStatus ? await input.newsStatus() : 'CLEAR';
    const mrpc = { symbol, params, bars: xauusdMrpcScalpBars, bid: tick.bid, ask: tick.ask, newsStatus };
    if (strategyId === 'XAUUSD_MRPC_SWING_H4') return { bars, evaluation: evaluateXauusdMrpcSwingH4Live(mrpc) };
    if (strategyId === 'XAUUSD_MRPC_SWING') return { bars, evaluation: evaluateXauusdMrpcSwingLive(mrpc) };
    return { bars, evaluation: evaluateXauusdMrpcScalpLive(mrpc) };
  } else if (strategyId === 'EMA_200_CROSS' || strategyId === 'ZONE_BASKET' || strategyId === 'CANDLE_PATTERN_CONFIRM') {
    const [m5, m15] = await Promise.all([load(5, 300), load(15, 300)]);
    emaBars = { m5, m15 };
    bars = m5;
  } else if (strategyId === 'ICHIMOKU_CLOUD') {
    bars = await load(timeframe, ICHIMOKU_LIVE_BARS);
  } else if (strategyId === GOLD_EMA_ID) {
    bars = await load(timeframe, GOLD_EMA_LIVE_BARS);
  } else if (strategyId === FVG_IFVG_ID) {
    bars = await load(timeframe, FVG_LIVE_BARS);
  } else if (strategyId === 'AI_MOMENTUM') {
    bars = await load(timeframe > 0 ? timeframe : 5, 200);
  } else {
    bars = await load(
      timeframe,
      strategyId === 'SILVER_BULLET' && timeframe <= 1
        ? 960
        : strategyId === 'SIDEWAYS_BREAKOUT' || strategyId === 'SIDEWAYS_BREAKOUT_V2' || strategyId === 'SIDEWAYS_BREAKOUT_V3'
          || strategyId === 'VOLATILITY_BREAKOUT' || strategyId === 'BREAKOUT_RETEST_FIB' || strategyId === 'SILVER_BULLET'
          || strategyId === 'XAUUSD_SESSION_BREAKOUT' || strategyId === 'RANGE_TRADING'
          ? 300
          : 200,
    );
    if (strategyId === 'RANGE_TRADING' && (params.enableCandlestickConfirm ?? 0) >= 1) {
      emaBars = { m5: bars, m15: await load(15, 300) };
    }
  }

  const evaluation = evaluateLiveSignal({
    strategyId,
    params,
    symbol,
    ask: tick.ask,
    bid: tick.bid,
    referenceAsk: input.referenceAsk,
    bars,
    smcBars,
    emaBars,
    sweepBars,
    goldScalpBars,
    goldScalpH1Bars,
    goldScalpM5Bars,
    sweepTimeframe: strategyId === 'LIQUIDITY_SWEEP' || strategyId === 'XAUUSD_SESSION_BREAKOUT' ? timeframe : undefined,
  });
  return { evaluation, bars, emaBars };
}
