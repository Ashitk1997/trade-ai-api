import { evaluateEma200Live } from './ema-200-cross.strategy';
import { evaluateLiquiditySweepLive, resolveLiquiditySweepMode, sweepBarsForMode } from './liquidity-sweep.strategy';
import { evaluateMomentumSignal } from './momentum.strategy';
import { evaluateMsmLive } from './msm-scalp.strategy';
import { evaluateSidewaysLive, sidewaysLevelMode } from './sideways-breakout.strategy';
import { evaluateSilverBulletLive } from './silver-bullet.strategy';
import { evaluateVolatilityLive } from './volatility-breakout.strategy';
import { evaluateXauusdSessionBreakoutLive } from './xauusd-session-breakout.strategy';
import { evaluateBreakoutRetestFibLive } from './breakout-retest-fib.strategy';
import { evaluatePdFvgFibVpLive } from './pd-fvg-fib-vp.strategy';
import { evaluatePdMidSweepLive, PD_MID_SWEEP_ID } from './pd-mid-sweep.strategy';
import { evaluateGoldEmaLive, GOLD_EMA_ID } from './gold-ema.strategy';
import { evaluateIchimokuLive } from './ichimoku-cloud.live';
import { evaluateFvgLive, FVG_IFVG_ID } from './fvg/fvg-ifvg.strategy';
import { evaluateRangeTradingLive } from './range-trading.strategy';
import { evaluateGoldScalpSweepLive } from './gold-scalp-sweep.strategy';
import { evaluateGoldScalpingH1Live } from './gold-scalping-h1.strategy';
import { evaluateGoldScalpingM5Live } from './gold-scalping-m5.strategy';
import { evaluateGoldScalpingLive } from './gold-scalping.strategy';
import { evaluateMtfTrendFollowingLive } from './mtf-trend-following.strategy';
import { evaluateSmartSrBreakoutLive } from './smart-sr-breakout.strategy';
import { evaluateXauusdMrpcScalpLive } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import {
  evaluateXauusdMrpcSwingH4Live,
  evaluateXauusdMrpcSwingLive,
} from './xauusd-mrpc-swing/xauusd-mrpc-swing.strategy';
import {
  isXauusdMrpcStrategyId,
  isXauusdMrpcSwingStrategyId,
  mrpcSwingDisplayBars,
} from './xauusd-mrpc-family.util';
import { evaluateSrrLive } from './srr-scalp.strategy';
import { emaCrossBarSignal } from './ema-cross.strategy';
import { rsiBarSignal } from './rsi-reversion.strategy';
import { completedBars } from './smc/smc-detect';
import { latestLiveSmcSignal, priceSmcSignal, resolveSmcParams, scanSmcGold } from './smc/smc-gold.strategy';
import { isSmcGoldStrategy } from './smc/smc-strategy.util';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import {
  BacktestResult,
  BacktestTrade,
  ForwardTestResult,
  LiveSignalEvaluation,
  LiveStrategyContext,
  PriceBar,
  StrategyId,
  StrategyParams,
  TradeSignal,
  isPdFvgStrategyId,
} from './strategy.types';
import { chartExitMode, simulateStrategyTrades, usesUnifiedTradeEngine } from './strategy-trade-engine';

function barSignal(strategyId: StrategyId, bars: PriceBar[], index: number, params: StrategyParams): TradeSignal {
  switch (strategyId) {
    case 'AI_MOMENTUM': {
      const movePercent = params.movePercent ?? 0.05;
      const reference = bars[0]?.close ?? bars[index].close;
      return evaluateMomentumSignal({
        referenceAsk: reference,
        ask: bars[index].close,
        movePercent,
      });
    }
    case 'EMA_CROSS':
      return emaCrossBarSignal(bars, index, params);
    case 'RSI_REVERSION':
      return rsiBarSignal(bars, index, params);
    case 'SMC_GOLD_PRO':
    case 'SMC_GOLD_CHALLENGE':
    case 'EMA_200_CROSS':
    case 'LIQUIDITY_SWEEP':
    case 'SRR_SCALP':
    case 'MSM_SCALP':
    case 'SIDEWAYS_BREAKOUT':
    case 'SIDEWAYS_BREAKOUT_V2':
    case 'SIDEWAYS_BREAKOUT_V3':
    case 'SILVER_BULLET':
    case 'VOLATILITY_BREAKOUT':
    case 'XAUUSD_SESSION_BREAKOUT':
    case 'GOLD_SCALP':
    case 'GOLD_SCALP_2H4':
    case 'GOLD_SCALP_SWEEP':
    case 'GOLD_SCALP_H1':
    case 'GOLD_SCALP_M5':
    case 'RANGE_TRADING':
    case 'BREAKOUT_RETEST_FIB':
    case 'PDH_PDL_FVG_FIB':
    case 'PDH_PDL_BREAKOUT_FVG':
    case 'PDH_PDL_MID_SWEEP':
    case 'ICHIMOKU_CLOUD':
    case 'FVG_IFVG':
    case 'GOLD_EMA_40_75':
    case 'MTF_TREND_FOLLOWING':
    case 'SMART_SR_BREAKOUT':
    case 'XAUUSD_MRPC_SCALP':
    case 'XAUUSD_MRPC_SWING':
    case 'XAUUSD_MRPC_SWING_H4':
    default:
      return 'HOLD';
  }
}

export function evaluateLiveSignal(context: LiveStrategyContext): LiveSignalEvaluation {
  const { strategyId, params, ask, referenceAsk, bars } = context;

  if (isSmcGoldStrategy(strategyId)) {
    return evaluateSmcLive(context);
  }

  if (strategyId === 'LIQUIDITY_SWEEP') {
    if (!context.sweepBars) {
      return { signal: 'HOLD', note: 'Liquidity sweep is waiting for H1 and M15 history.' };
    }
    const mode = resolveLiquiditySweepMode(context.sweepTimeframe ?? 15);
    return evaluateLiquiditySweepLive({
      symbol: context.symbol,
      params,
      sweepBars: context.sweepBars,
      bid: context.bid,
      ask,
      mode,
    });
  }

  if (strategyId === 'SRR_SCALP') {
    if (!bars || bars.length < 10) {
      return { signal: 'HOLD', note: 'SRR scalp is waiting for M5 session candles.' };
    }
    return evaluateSrrLive({
      symbol: context.symbol,
      params,
      bars,
      ask,
      bid: context.bid,
    });
  }

  if (strategyId === 'MSM_SCALP') {
    if (!bars || bars.length < 30) {
      return { signal: 'HOLD', note: 'MSM scalp is waiting for more session candles.' };
    }
    return evaluateMsmLive({ symbol: context.symbol, params, bars });
  }

  if (strategyId === 'SILVER_BULLET') {
    if (!bars || bars.length < 40) {
      return { signal: 'HOLD', note: 'Silver Bullet is waiting for session candles.' };
    }
    return evaluateSilverBulletLive({ symbol: context.symbol, params, bars });
  }

  if (strategyId === 'VOLATILITY_BREAKOUT') {
    if (!bars || bars.length < 40) {
      return { signal: 'HOLD', note: 'Volatility breakout is waiting for Donchian and ATR candles.' };
    }
    return evaluateVolatilityLive({ symbol: context.symbol, params, bars });
  }

  if (strategyId === 'XAUUSD_SESSION_BREAKOUT') {
    if (!bars || bars.length < 32) {
      return { signal: 'HOLD', note: 'Session Breakout PRO is waiting for M15 IST session candles.' };
    }
    return evaluateXauusdSessionBreakoutLive({
      symbol: context.symbol,
      params,
      bars,
      timeframeMinutes: context.sweepTimeframe ?? 15,
    });
  }

  if (strategyId === 'BREAKOUT_RETEST_FIB') {
    if (!bars || bars.length < 35) {
      return { signal: 'HOLD', note: 'Breakout + Retest (Fib) is waiting for M15 range candles.' };
    }
    return evaluateBreakoutRetestFibLive({ symbol: context.symbol, params, bars });
  }

  if (strategyId === GOLD_EMA_ID) {
    return evaluateGoldEmaLive({ symbol: context.symbol, params, bars: bars ?? [] });
  }

  if (isPdFvgStrategyId(strategyId)) {
    if (!bars || bars.length < 80) {
      return { signal: 'HOLD', note: 'PDH/PDL + FVG is waiting for M15 history.' };
    }
    return evaluatePdFvgFibVpLive({ strategyId, symbol: context.symbol, params, bars, d1Bars: context.d1Bars });
  }

  if (strategyId === PD_MID_SWEEP_ID) {
    if (!bars || bars.length < 80) {
      return { signal: 'HOLD', note: 'PDH/PDL 50% Sweep is waiting for M15 history.' };
    }
    return evaluatePdMidSweepLive({ symbol: context.symbol, params, bars, d1Bars: context.d1Bars });
  }

  if (strategyId === 'ICHIMOKU_CLOUD') {
    return evaluateIchimokuLive({ symbol: context.symbol, params, bars: bars ?? [] });
  }

  if (strategyId === FVG_IFVG_ID) {
    return evaluateFvgLive({ symbol: context.symbol, params, bars: bars ?? [], bid: context.bid });
  }

  if (strategyId === 'SIDEWAYS_BREAKOUT' || strategyId === 'SIDEWAYS_BREAKOUT_V2' || strategyId === 'SIDEWAYS_BREAKOUT_V3') {
    if (!bars || bars.length < 40) {
      return { signal: 'HOLD', note: 'Sideways breakout is waiting for range candles.' };
    }
    return evaluateSidewaysLive({
      symbol: context.symbol,
      params,
      bars,
      mode: sidewaysLevelMode(strategyId),
    });
  }

  if (strategyId === 'RANGE_TRADING') {
    if (!bars || bars.length < 50) {
      return { signal: 'HOLD', note: 'Range Trading is waiting for M5 candles (40-bar lookback).' };
    }
    return evaluateRangeTradingLive({
      symbol: context.symbol,
      params,
      bars,
      bid: context.bid,
      ask,
    });
  }

  if (strategyId === 'GOLD_SCALP' || strategyId === 'GOLD_SCALP_2H4') {
    if (!context.goldScalpBars) {
      return { signal: 'HOLD', note: 'Gold Scalping is waiting for H4 and H1 history.' };
    }
    return evaluateGoldScalpingLive({
      symbol: context.symbol,
      params,
      goldScalpBars: context.goldScalpBars,
      ask,
      bid: context.bid,
      strategyId,
    });
  }

  if (strategyId === 'GOLD_SCALP_SWEEP') {
    if (!context.goldScalpBars) {
      return { signal: 'HOLD', note: 'Gold Scalp Sweep is waiting for H4 and H1 history.' };
    }
    return evaluateGoldScalpSweepLive({
      symbol: context.symbol,
      params,
      goldScalpBars: context.goldScalpBars,
      ask,
      bid: context.bid,
    });
  }

  if (strategyId === 'GOLD_SCALP_H1') {
    if (!context.goldScalpH1Bars) {
      return { signal: 'HOLD', note: 'Gold Scalping (H1) is waiting for H1 and M15 history.' };
    }
    return evaluateGoldScalpingH1Live({
      symbol: context.symbol,
      params,
      goldScalpH1Bars: context.goldScalpH1Bars,
      ask,
      bid: context.bid,
      strategyId,
    });
  }

  if (strategyId === 'GOLD_SCALP_M5') {
    if (!context.goldScalpM5Bars) {
      return { signal: 'HOLD', note: 'Gold Scalping (M5) is waiting for M5 and M1 history.' };
    }
    return evaluateGoldScalpingM5Live({
      symbol: context.symbol,
      params,
      goldScalpM5Bars: context.goldScalpM5Bars,
      ask,
      bid: context.bid,
      strategyId,
    });
  }

  if (strategyId === 'MTF_TREND_FOLLOWING') {
    if (!context.mtfTrendBars) {
      return { signal: 'HOLD', note: 'MTF Trend Following is waiting for M5, M15, H1, and H4 history.' };
    }
    return evaluateMtfTrendFollowingLive({
      symbol: context.symbol,
      params,
      bars: context.mtfTrendBars,
      ask,
      bid: context.bid,
    });
  }

  if (isXauusdMrpcStrategyId(strategyId)) {
    if (!context.xauusdMrpcScalpBars) {
      return { signal: 'HOLD', note: 'MRPC engine is waiting for D1, H4, H1, M15, M5, and M1 history.' };
    }
    if (strategyId === 'XAUUSD_MRPC_SWING_H4') {
      return evaluateXauusdMrpcSwingH4Live({
        symbol: context.symbol,
        params,
        bars: context.xauusdMrpcScalpBars,
        bid: context.bid,
        ask,
      });
    }
    if (strategyId === 'XAUUSD_MRPC_SWING') {
      return evaluateXauusdMrpcSwingLive({
        symbol: context.symbol,
        params,
        bars: context.xauusdMrpcScalpBars,
        bid: context.bid,
        ask,
      });
    }
    return evaluateXauusdMrpcScalpLive({
      symbol: context.symbol,
      params,
      bars: context.xauusdMrpcScalpBars,
      bid: context.bid,
      ask,
    });
  }

  if (strategyId === 'SMART_SR_BREAKOUT') {
    if (!context.mtfTrendBars) {
      return { signal: 'HOLD', note: 'Smart S/R Breakout is waiting for M5, M15, H1, and H4 history.' };
    }
    const chartTf = context.sweepTimeframe && context.sweepTimeframe > 0 ? context.sweepTimeframe : 15;
    return evaluateSmartSrBreakoutLive({
      symbol: context.symbol,
      params,
      bars: context.mtfTrendBars,
      chartTimeframe: chartTf,
    });
  }

  if (strategyId === 'EMA_200_CROSS') {
    if (!context.emaBars) {
      return { signal: 'HOLD', note: 'EMA 20/50 cross is waiting for M5 and M15 history.' };
    }
    return evaluateEma200Live({
      symbol: context.symbol,
      params,
      m5: context.emaBars.m5,
      m15: context.emaBars.m15,
      bid: context.bid,
      ask,
    });
  }

  if (strategyId === 'AI_MOMENTUM') {
    if (!bars || bars.length < 2) {
      return { signal: 'HOLD', note: 'AI Momentum is waiting for M5 candles.' };
    }
    const movePercent = params.movePercent ?? 0.05;
    const ref = referenceAsk ?? bars[0]?.close ?? ask;
    const signal = evaluateMomentumSignal({ referenceAsk: ref, ask, movePercent });
    return { signal, referenceAsk: ref };
  }

  if (!bars || bars.length < 2) {
    return { signal: 'HOLD', note: 'Not enough candles yet.' };
  }

  const index = bars.length - 1;
  const signal = barSignal(strategyId, bars, index, params);
  return { signal, referenceAsk: referenceAsk ?? ask };
}

function evaluateSmcLive(context: LiveStrategyContext): LiveSignalEvaluation {
  if (!context.smcBars) {
    return { signal: 'HOLD', note: 'SMC Gold is waiting for H4, H1, M15, and M5 history.' };
  }
  const now = Math.floor(Date.now() / 1000);
  const closed = {
    h4: completedBars(context.smcBars.h4, SMC_PERIOD_SEC.H4, now),
    h1: completedBars(context.smcBars.h1, SMC_PERIOD_SEC.H1, now),
    m15: completedBars(context.smcBars.m15, SMC_PERIOD_SEC.M15, now),
    m5: completedBars(context.smcBars.m5, SMC_PERIOD_SEC.M5, now),
  };
  if (closed.h4.length < 10 || closed.h1.length < 30 || closed.m15.length < 30 || closed.m5.length < 30) {
    return { signal: 'HOLD', note: 'SMC Gold needs more closed H4, H1, M15, and M5 candles.' };
  }
  const scan = scanSmcGold(closed, context.params);
  const fresh = latestLiveSmcSignal(scan, closed.m15.at(-1));
  if (!fresh) {
    return { signal: 'HOLD', note: 'No new SMC Gold entry on the latest closed M15 candle.' };
  }
  const priced = priceSmcSignal(fresh, { bid: context.bid, ask: context.ask }, resolveSmcParams(context.params));
  if (!Number.isFinite(priced.entryPrice) || !Number.isFinite(priced.stopLoss) || !Number.isFinite(priced.takeProfit)) {
    return { signal: 'HOLD', note: priced.reason };
  }
  return {
    signal: priced.side,
    alertKey: `${context.strategyId}:M15:${fresh.confirmTime}:${priced.side}`,
    note: priced.reason,
    entryPrice: priced.entryPrice,
    stopLoss: priced.stopLoss,
    takeProfit: priced.takeProfit,
    takeProfit1: priced.takeProfit1,
    takeProfit2: priced.takeProfit,
  };
}

export function runBacktest(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  bars: PriceBar[];
  params: StrategyParams;
  smcBars?: import('./smc/smc.types').SmcBarSet;
  sweepBars?: import('./liquidity-sweep.strategy').SweepBarSet;
  goldScalpBars?: import('./gold-scalping.strategy').GoldScalpBarSet;
  goldScalpH1Bars?: import('./gold-scalping-h1.strategy').GoldScalpH1BarSet;
  goldScalpM5Bars?: import('./gold-scalping-m5.strategy').GoldScalpM5BarSet;
  mtfTrendBars?: import('./mtf-trend-following.strategy').MtfTrendBarSet;
  xauusdMrpcScalpBars?: import('./xauusd-mrpc-scalp/xauusd-mrpc-scalp.types').XauusdMrpcScalpBarSet;
  profitProtection?: import('./profit-protection-backtest').BacktestProfitProtection;
  lots?: number;
}): BacktestResult {
  const { strategyId, symbol, timeframe, bars, params } = input;

  if (usesUnifiedTradeEngine(strategyId)) {
    const trades = simulateStrategyTrades({
      strategyId,
      symbol,
      params,
      timeframe,
      bars,
      smcBars: input.smcBars,
      sweepBars: input.sweepBars,
      goldScalpBars: input.goldScalpBars,
      goldScalpH1Bars: input.goldScalpH1Bars,
      goldScalpM5Bars: input.goldScalpM5Bars,
      mtfTrendBars: input.mtfTrendBars,
      xauusdMrpcScalpBars: input.xauusdMrpcScalpBars,
      profitProtection: input.profitProtection,
      lots: input.lots,
    });
    const barsUsed = isSmcGoldStrategy(strategyId) && input.smcBars
      ? input.smcBars.m15.length
      : strategyId === 'LIQUIDITY_SWEEP' && input.sweepBars
        ? sweepBarsForMode(input.sweepBars, resolveLiquiditySweepMode(timeframe)).length
        : strategyId === 'MTF_TREND_FOLLOWING' && input.mtfTrendBars
          ? input.mtfTrendBars.m5.length
          : strategyId === 'SMART_SR_BREAKOUT' && input.mtfTrendBars
            ? input.mtfTrendBars.m15.length
            : strategyId === 'XAUUSD_MRPC_SCALP' && input.xauusdMrpcScalpBars
              ? input.xauusdMrpcScalpBars.m5.length
              : isXauusdMrpcSwingStrategyId(strategyId) && input.xauusdMrpcScalpBars
                ? mrpcSwingDisplayBars(input.xauusdMrpcScalpBars, strategyId).length
                : bars.length;
  return summarize(strategyId, symbol, timeframe, barsUsed, trades);
  }

  const trades: BacktestTrade[] = [];
  if (bars.length < 5) {
    return {
      strategyId,
      symbol,
      timeframe,
      barsUsed: bars.length,
      trades,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      netPoints: 0,
    };
  }

  let position: 'BUY' | 'SELL' | null = null;
  let entryPrice = 0;
  let entryTime = 0;

  for (let i = 1; i < bars.length; i += 1) {
    const signal = barSignal(strategyId, bars, i, params);
    const price = bars[i].close;

    if (position && signal !== 'HOLD' && signal !== position) {
      const points = position === 'BUY' ? price - entryPrice : entryPrice - price;
      trades.push({
        side: position,
        entryTime,
        entryPrice,
        exitTime: bars[i].time,
        exitPrice: price,
        points,
      });
      position = null;
    }

    if (!position && (signal === 'BUY' || signal === 'SELL')) {
      position = signal;
      entryPrice = price;
      entryTime = bars[i].time;
    }
  }

  if (position) {
    const last = bars[bars.length - 1];
    const points = position === 'BUY' ? last.close - entryPrice : entryPrice - last.close;
    trades.push({
      side: position,
      entryTime,
      entryPrice,
      exitTime: last.time,
      exitPrice: last.close,
      points,
    });
  }

  return summarize(strategyId, symbol, timeframe, bars.length, trades);
}

function summarize(
  strategyId: StrategyId,
  symbol: string,
  timeframe: number,
  barsUsed: number,
  trades: BacktestTrade[],
): BacktestResult {
  const wins = trades.filter((trade) => trade.points > 0).length;
  const losses = trades.filter((trade) => trade.points <= 0).length;
  const netPoints = trades.reduce((sum, trade) => sum + trade.points, 0);
  return {
    strategyId,
    symbol,
    timeframe,
    barsUsed,
    trades,
    totalTrades: trades.length,
    wins,
    losses,
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    netPoints,
  };
}

export function toForwardTestResult(
  strategyId: StrategyId,
  symbol: string,
  evaluation: ReturnType<typeof evaluateLiveSignal>,
  tick: { ask: number; bid: number },
): ForwardTestResult {
  return {
    strategyId,
    symbol,
    signal: evaluation.signal,
    ask: tick.ask,
    bid: tick.bid,
    referenceAsk: evaluation.referenceAsk,
    note: evaluation.note,
    entryPrice: evaluation.entryPrice,
    stopLoss: evaluation.stopLoss,
    takeProfit: evaluation.takeProfit,
  };
}
