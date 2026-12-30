import { barTimeToUtc, nowOnBarClock } from './bar-time.util';
import { barPeriodSeconds, backtestTimeframeLabel, collectSetups, resolveBacktestRunPreset } from './backtest-report';
import { MT5_TF } from './mt5-timeframes';
import { completedBars } from './smc/smc-detect';
import { isSmcGoldStrategy } from './smc/smc-strategy.util';
import { SMC_PERIOD_SEC, SMC_TF } from './smc/smc.types';
import { isFxSpotSessionOpen, tradeOnSelectedDays } from './strategy-ist-calendar.util';
import { mergeStrategyParams } from './strategy-catalog';
import type { LiveSignalEvaluation, PriceBar, StrategyId, StrategyParams } from './strategy.types';
import { isXauusdMrpcStrategyId, isXauusdMrpcSwingStrategyId, mrpcSwingChartTimeframe } from './xauusd-mrpc-family.util';
import { XAUUSD_MRPC_TF } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';

/** Candles loaded for a live signal: enough that averages, swings and ranges are those of the backtest. */
export const SHARED_LIVE_BARS = 1500;
/** MRPC Scalp judges each candle on the last 400 of every timeframe; Swing on all candles of its own. */
const MRPC_LIVE_BARS = 420;
/** AI Momentum measures from the first candle of the backtest, which starts 600 candles before the chosen period. */
const MOMENTUM_BARS = 600;

type SetupInput = Parameters<typeof collectSetups>[0];
type Load = (timeframe: number, maxBars: number) => Promise<PriceBar[]>;

/** Saved sessions and alerts also give hours and days in minutes; candles are asked for with the MT5 code. */
const MT5_CODES: Record<number, number> = { 60: MT5_TF.H1, 240: MT5_TF.H4, 1440: MT5_TF.D1 };

/** The timeframe auto trade follows: some strategies always read the same candles. */
export function sharedLiveTimeframe(strategyId: StrategyId, chosen: number): number {
  const timeframe = MT5_CODES[chosen] ?? chosen;
  if (isSmcGoldStrategy(strategyId)) return 15;
  if (isXauusdMrpcSwingStrategyId(strategyId)) return mrpcSwingChartTimeframe(strategyId);
  if (strategyId === 'XAUUSD_MRPC_SCALP' || strategyId === 'MTF_TREND_FOLLOWING') return 5;
  // Sessions saved before the D1 fix stored H6 for "D1".
  if (strategyId === 'LIQUIDITY_SWEEP') return timeframe === MT5_TF.H6 ? MT5_TF.D1 : timeframe > 0 ? timeframe : 15;
  return timeframe > 0 ? timeframe : resolveBacktestRunPreset(strategyId).timeframe;
}

/** All candle sets of a strategy by timeframe; `entry` is the timeframe whose open can be the entry. */
async function loadCandles(strategyId: StrategyId, timeframe: number, load: Load) {
  const frames = isSmcGoldStrategy(strategyId)
    ? [SMC_TF.M5, SMC_TF.M15, SMC_TF.H1, SMC_TF.H4]
    : isXauusdMrpcStrategyId(strategyId)
      ? [XAUUSD_MRPC_TF.D1, XAUUSD_MRPC_TF.H4, XAUUSD_MRPC_TF.H1, XAUUSD_MRPC_TF.M15, XAUUSD_MRPC_TF.M5, XAUUSD_MRPC_TF.M1]
      : strategyId === 'MTF_TREND_FOLLOWING' || strategyId === 'SMART_SR_BREAKOUT'
        ? [...new Set<number>([5, 15, MT5_TF.H1, MT5_TF.H4, timeframe])]
        : [timeframe];
  const maxBars = strategyId === 'XAUUSD_MRPC_SCALP' ? MRPC_LIVE_BARS : strategyId === 'AI_MOMENTUM' ? MOMENTUM_BARS : SHARED_LIVE_BARS;
  const sets = await Promise.all(frames.map((frame) => load(frame, maxBars)));
  return { bars: new Map<number, PriceBar[]>(frames.map((frame, i) => [frame, sets[i]])), entry: timeframe };
}

/** Closed candles only, and for the entry timeframe one more with nothing but its open price. */
function setupInput(
  input: { strategyId: StrategyId; symbol: string; params: StrategyParams; timeframe: number },
  bars: (timeframe: number) => PriceBar[],
): Omit<SetupInput, 'fromSec'> {
  const { strategyId, symbol, params, timeframe } = input;
  const base = { preset: { ...resolveBacktestRunPreset(strategyId), timeframe }, symbol, params };
  if (isSmcGoldStrategy(strategyId)) {
    return { ...base, bars: bars(SMC_TF.M15), smcBars: { m5: bars(SMC_TF.M5), m15: bars(SMC_TF.M15), h1: bars(SMC_TF.H1), h4: bars(SMC_TF.H4) } };
  }
  if (isXauusdMrpcStrategyId(strategyId)) {
    const tf = XAUUSD_MRPC_TF;
    return {
      ...base,
      bars: bars(timeframe),
      xauusdMrpcScalpBars: { d1: bars(tf.D1), h4: bars(tf.H4), h1: bars(tf.H1), m15: bars(tf.M15), m5: bars(tf.M5), m1: bars(tf.M1) },
    };
  }
  if (strategyId === 'MTF_TREND_FOLLOWING' || strategyId === 'SMART_SR_BREAKOUT') {
    return { ...base, bars: bars(timeframe), mtfTrendBars: { m5: bars(5), m15: bars(15), h1: bars(MT5_TF.H1), h4: bars(MT5_TF.H4) } };
  }
  if (strategyId === 'LIQUIDITY_SWEEP') {
    // The backtest scans one timeframe; its slot in the set is the one its label names.
    const own = bars(timeframe);
    return { ...base, bars: own, sweepBars: { m5: own, m15: own, h1: own, d1: own } };
  }
  return { ...base, bars: bars(timeframe) };
}

/** These scans hold back new setups until SL or TP3 of the last one, but only once that candle is in the history. */
const ONE_AT_A_TIME: ReadonlySet<string> = new Set(['SMART_SR_BREAKOUT', 'MTF_TREND_FOLLOWING']);

type Setup = ReturnType<typeof collectSetups>[number];

/** Live the last trade can still be open: the backtest, which sees its end later, takes no other trade until then. */
function withoutSetupsDuringTrade(setups: Setup[], bars: PriceBar[]): Setup[] {
  let openUntil = -Infinity;
  return setups.filter((setup) => {
    // The candle that ends the last trade may close with a new signal, but its open comes too early for an entry.
    if (setup.entryAtBarOpen ? setup.time <= openUntil : setup.time < openUntil) return false;
    const buy = setup.side === 'BUY';
    const stopLoss = setup.scanStopLoss ?? setup.stopLoss;
    openUntil = bars.find((bar) => (setup.entryAtBarOpen ? bar.time >= setup.time : bar.time > setup.time) && (buy
      ? bar.low <= stopLoss || bar.high >= setup.tp3
      : bar.high >= stopLoss || bar.low <= setup.tp3))?.time ?? Infinity;
    return true;
  });
}

/** Setups that fill inside a candle, at the first touch of a level. */
const INTRABAR: ReadonlySet<string> = new Set(['SILVER_BULLET', 'XAUUSD_SESSION_BREAKOUT']);
/** An intrabar setup is taken only while the price is still this near its level (part of the SL distance). */
const INTRABAR_MAX_MOVE = 0.25;

/**
 * Live signal: the backtest's own setups (collectSetups) on the candles up to now, and of those only the one that the
 * backtest enters at this moment. Everything about the strategy, also its days, sessions and pauses, is the backtest's.
 */
export async function evaluateSharedLive(input: {
  strategyId: StrategyId;
  symbol: string;
  timeframe: number;
  params: StrategyParams;
  bid: number;
  load: Load;
}): Promise<{ evaluation: LiveSignalEvaluation; bars?: PriceBar[] }> {
  const { strategyId, load } = input;
  const timeframe = sharedLiveTimeframe(strategyId, input.timeframe);
  const nowSec = Math.floor(Date.now() / 1000);
  const hold = (note: string, bars?: PriceBar[]) => ({ evaluation: { signal: 'HOLD' as const, note }, bars });
  if (!isFxSpotSessionOpen(nowSec)) return hold('Weekend market break — no live signal (Sat–Sun IST).');

  const { bars: loaded, entry: entryFrame } = await loadCandles(strategyId, timeframe, load);
  const mainBars = loaded.get(timeframe) ?? [];
  const entrySource = loaded.get(entryFrame) ?? [];
  const now = nowOnBarClock(entrySource, nowSec);
  const closed = new Map([...loaded].map(([frame, bars]) => [frame, completedBars(bars, barPeriodSeconds(frame), now)] as const));
  const entrySec = barPeriodSeconds(entryFrame);
  const last = closed.get(entryFrame)!.at(-1);
  if (!last) return hold('Waiting for candle history.', mainBars);

  // The candle after the last closed one: after a weekend or a daily break it does not start right at its close.
  const forming = entrySource.find((bar) => bar.time > last.time && bar.time <= now && now < bar.time + entrySec);
  const toUtc = barTimeToUtc(entrySource);
  // No price in the new candle yet: its open is the price now, and auto trade waits for the real one.
  const time = forming?.time ?? last.time + entrySec;
  if (now >= time + entrySec) return hold('The market has not opened a new candle yet.', mainBars);

  const intrabar = INTRABAR.has(strategyId);
  const open = forming?.open ?? input.bid;
  const entryBar = intrabar && forming ? forming : { time, timeUtc: toUtc(time), open, high: open, low: open, close: open };
  const withEntry = [...closed.get(entryFrame)!, entryBar];
  const series = (frame: number) => (frame === entryFrame ? withEntry : closed.get(frame) ?? []);
  // The challenge plan has its own fixed SL, as in the backtest.
  const params = strategyId === 'SMC_GOLD_CHALLENGE'
    ? { ...input.params, stopLossPoints: mergeStrategyParams(strategyId, undefined).stopLossPoints }
    : input.params;
  const smc = isSmcGoldStrategy(strategyId);
  const signalSec = smc ? SMC_PERIOD_SEC.M15 : barPeriodSeconds(timeframe);
  const all = collectSetups({
    ...setupInput({ strategyId, symbol: input.symbol, params, timeframe }, series),
    fromSec: 0,
    signalFromSec: last.time + entrySec,
  });
  const setups = ONE_AT_A_TIME.has(strategyId) ? withoutSetupsDuringTrade(all, series(timeframe)) : all;
  const setup = setups.filter((row) => row.time === (row.entryAtBarOpen || smc || intrabar ? time : last.time)).at(-1);
  if (!setup) return hold(`No setup on the last closed ${backtestTimeframeLabel(timeframe)} candle.`, mainBars);
  // The backtest leaves out the trades of Saturday and Sunday, by the time of the setup.
  if (!tradeOnSelectedDays(toUtc(setup.time), 'ALL')) return hold('The entry candle falls on the weekend (Sat–Sun IST).', mainBars);
  if (intrabar && Math.abs(input.bid - setup.entry) > INTRABAR_MAX_MOVE * Math.abs(setup.entry - setup.stopLoss)) {
    return hold(`The price has already left the entry level ${setup.entry}.`, mainBars);
  }

  // The first price of a long candle can come later than its start (daily break): the age counts from there.
  const small = forming && entrySec >= SMC_PERIOD_SEC.H1 ? await load(5, 600) : [];
  const firstPrice = small.find((bar) => bar.time >= time)?.time ?? time;
  // The trailing SL of the backtest starts with the first candle after the one of the setup.
  const trailFrom = (Math.floor(setup.time / signalSec) + (setup.entryAtBarOpen === false ? 0 : 1)) * signalSec;
  return {
    bars: mainBars,
    evaluation: {
      signal: setup.side,
      alertKey: `${strategyId}:${signalSec}:${time}`,
      setupEntryTime: time,
      ...(forming ? { setupAgeSec: intrabar ? 0 : Math.max(0, now - firstPrice) } : {}),
      signalSec,
      trailFromSec: toUtc(trailFrom),
      note: setup.reason ?? `${setup.side} setup on the ${backtestTimeframeLabel(timeframe)} candle that closed at ${setup.entry}.`,
      entryPrice: setup.entry,
      stopLoss: setup.stopLoss,
      takeProfit: setup.tp1,
      takeProfit1: setup.tp1,
      takeProfit2: setup.tp2,
      takeProfit3: setup.tp3,
    },
  };
}
