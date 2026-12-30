import { barTimeToUtc, nowOnBarClock } from './bar-time.util';
import type { GoldScalpSetup } from './gold-scalping.strategy';
import { completedBars } from './smc/smc-detect';
import { isFxSpotSessionOpen, tradeOnSelectedDays } from './strategy-ist-calendar.util';
import type { LiveSignalEvaluation, PriceBar } from './strategy.types';

/**
 * Live signal of every Gold Scalp strategy: the backtest's own scan on the last closed candle, with entry at the
 * open of the candle after it. Candle times are broker server time, so "now" is moved to that clock first.
 */
export function evaluateGoldScalpLive(input: {
  label: string;
  frame: string;
  keyPrefix: string;
  signalBars: PriceBar[];
  stopBars: PriceBar[];
  signalSec: number;
  stopSec: number;
  bid: number;
  scan: (signalBars: PriceBar[], stopBars: PriceBar[]) => GoldScalpSetup[];
  /** Why the scan can find nothing on a closed candle. */
  noSetup: string;
}): LiveSignalEvaluation {
  const { label, frame, signalBars, signalSec, stopSec } = input;
  const nowSec = Math.floor(Date.now() / 1000);
  const hold = (note: string): LiveSignalEvaluation => ({ signal: 'HOLD', note });
  if (!isFxSpotSessionOpen(nowSec)) return hold(`Weekend market break — no ${label} live signal (Sat–Sun IST).`);
  const now = nowOnBarClock(signalBars, nowSec);
  const closed = completedBars(signalBars, signalSec, now);
  const stopBars = completedBars(input.stopBars, stopSec, now);
  const signalBar = closed.at(-1);
  if (!signalBar) return hold(`${label}: waiting for the current ${frame} candle to close before choosing direction.`);
  if (stopBars.length < 4) return hold(`${label} is waiting for candle history.`);

  // The candle after the signal: after a weekend or a daily break it does not start right at the signal's close.
  const forming = signalBars.find((bar) => bar.time > signalBar.time && bar.time <= now && now < bar.time + signalSec);
  const entryTime = forming?.time ?? signalBar.time + signalSec;
  if (now >= entryTime + signalSec) return hold(`${label}: the market has not opened a new ${frame} candle yet.`);
  if (!tradeOnSelectedDays(barTimeToUtc(signalBars)(entryTime), 'ALL')) {
    return hold(`Entry ${frame} falls on weekend (backtest excludes Sat–Sun IST).`);
  }
  // No price in the new candle yet: its open is the price now.
  const entryBar: PriceBar = forming ?? { time: entryTime, open: input.bid, high: input.bid, low: input.bid, close: input.bid };
  const fresh = input.scan([...closed, entryBar], stopBars).find((row) => row.signalTime === signalBar.time);
  if (!fresh) return hold(input.noSetup);

  // The first price of a candle can come later than its start (daily break): the age counts from there.
  const firstPrice = input.stopBars.find((bar) => bar.time >= entryTime)?.time;
  return {
    signal: fresh.side,
    alertKey: `${input.keyPrefix}:${fresh.signalTime}`,
    setupEntryTime: fresh.entryTime,
    signalSec,
    // The backtest follows the trade from the candle after the entry candle.
    trailFromSec: barTimeToUtc(signalBars)(fresh.entryTime) + signalSec,
    ...(forming && firstPrice !== undefined ? { setupAgeSec: Math.max(0, now - firstPrice) } : {}),
    note: fresh.reason,
    entryPrice: fresh.entryPrice,
    stopLoss: fresh.stopLoss,
    takeProfit: fresh.takeProfit1,
    takeProfit1: fresh.takeProfit1,
    takeProfit2: fresh.takeProfit2,
    takeProfit3: fresh.takeProfit3,
  };
}
