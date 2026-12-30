import {
  chasing, currentStop, decideExit, decideWaiting, entryChaseLevel, entryReached, firstTargetReached, nextTrailStop,
} from '../engine/rules';
import { lotsOfPart, partsOf, readCandle } from '../engine/part-exits';
import { isEntryAllowed, istClock, SESSION_OPEN } from '../market/session';
import { Bar, Setup, Strategy, StrategyParams } from '../strategy/strategy.types';
import { withLevels } from '../strategy/target';

/** Where the index was: at the opening price of a one-minute candle, or at a level inside it. */
export interface Fill {
  bar: Bar;
  spot: number;
  atOpen: boolean;
}
export interface FollowedTrade {
  entry: Fill;
  /** The first target was reached here and the stop moved to the entry, when the setup has one. */
  partial?: Fill;
  /** The share of the lots sold there: half in whole lots, so 0 for 1 lot. */
  partialShare?: number;
  /** The sales in order and their lots (strategies with their own exits); the last one is also `exit`. */
  parts?: Array<{ fill: Fill; reason: string; lots: number }>;
  exit: Fill;
  reason: string;
}
export type Followed = FollowedTrade | 'NO_DATA' | null;
/** A strategy's trailing stop, as set on it. */
export interface Trail {
  trailStartR?: number;
  trailDistanceR?: number;
  trailRemoveTarget?: boolean;
}

/** Larger candles from one-minute candles, starting at 09:15 like the exchange's. */
export function groupMinutes(minutes: Bar[], timeframe: number): Bar[] {
  const size = timeframe * 60;
  const out: Bar[] = [];
  for (const bar of minutes) {
    const open = istClock(bar.time).midnight + SESSION_OPEN;
    const time = open + Math.floor((bar.time - open) / size) * size;
    const last = out[out.length - 1];
    if (last?.time === time) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
    } else out.push({ ...bar, time });
  }
  return out;
}

/**
 * Setups of one day and what became of them. The strategy sees what the live engine shows it: the closed
 * candles of the last `lookbackDays` days. `minutes` are the day's one-minute candles. `lots` decide what
 * is sold before the last exit: whole lots only.
 */
export function runDay(
  strategy: Strategy, params: StrategyParams, candles: Bar[], minutes: Bar[], timeframe: number, day: string, lookbackDays: number,
  trail: Trail = {}, lots?: number,
): Array<{ setup: Setup; result: Followed }> {
  const size = timeframe * 60;
  const out: Array<{ setup: Setup; result: Followed }> = [];
  const dayStart = Date.parse(`${day}T00:00:00+05:30`) / 1000;
  let start = 0;
  let freeFrom = 0;
  let entered = 0;
  for (let i = 0; i < candles.length && candles[i].time < dayStart + 86_400; i += 1) {
    if (candles[i].time < dayStart) continue;
    const { seconds } = istClock(candles[i].time);
    const knownAt = candles[i].time + size;
    if (seconds < SESSION_OPEN || (seconds - SESSION_OPEN) % size !== 0 || !isEntryAllowed(knownAt)) continue;
    if (strategy.flips ? knownAt < freeFrom : knownAt <= freeFrom) continue;
    while (candles[start].time < dayStart - lookbackDays * 86_400) start += 1;
    const found = strategy.evaluate(candles.slice(start, i + 1), { ...params, timeframe }, freeFrom);
    if (!found) continue;
    const setup = withLevels(found, params);
    const result = strategy.partExits
      ? followParts(strategy.partExits, setup, i, candles, size, minutes, lots ?? 1) : followSetup(setup, knownAt, minutes, trail, lots);
    out.push({ setup, result });
    if (!strategy.oneAtATime) continue;
    if (result === 'NO_DATA') break;
    if (result) entered += 1;
    if (params.maxTradesPerDay && entered >= params.maxTradesPerDay) break;
    if (result) {
      freeFrom = result.exit.bar.time;
      continue;
    }
    // Never entered: a limit order waits until the end of the day, unless the index jumped past its stop.
    const jumped = minutes.find((bar) => bar.time >= knownAt
      && decideWaiting(asTrade(setup, day), bar.open, bar.time) === 'INVALIDATED');
    if (!jumped) break;
    freeFrom = jumped.time;
  }
  return out;
}

const asTrade = (setup: Setup, tradingDay: string, trail: Trail = {}) => ({
  ...(trail.trailDistanceR === undefined ? {} : {
    trailStartR: trail.trailStartR, trailDistanceR: trail.trailDistanceR, trailRemoveTarget: trail.trailRemoveTarget,
  }),
  trailStop: undefined as number | undefined,
  side: setup.side,
  entryType: setup.entryType ?? ('STOP' as const),
  spotEntry: setup.entry,
  spotStop: setup.stopLoss,
  spotCancel: setup.cancelAt,
  spotTarget1: setup.target1,
  spotTarget: setup.target,
  target1Done: false,
  tradingDay,
  exitRequested: false,
});

/**
 * Follows one setup over the day's one-minute index candles with the live engine's own rules.
 * The order of prices inside a minute is unknown, so when the stop and another level are both touched,
 * the stop counts. A trailing stop moves at the end of each minute. Returns null when it was never entered, and 'NO_DATA' when the candles end before the trade does.
 */
export function followSetup(setup: Setup, knownAt: number, minutes: Bar[], trail: Trail = {}, lots = 2): Followed {
  const trade = asTrade(setup, istClock(knownAt).day, trail);
  let entry: Fill | null = null;
  let partial: Fill | undefined;
  const partialShare = Math.floor(lots / 2) / lots;
  const step = () => ({ partial, ...(partial ? { partialShare } : {}) });
  for (const bar of minutes) {
    if (bar.time < knownAt) continue;
    const worst = setup.side === 'BUY' ? bar.low : bar.high;
    let best = setup.side === 'BUY' ? bar.high : bar.low;
    let enteredInside = false;
    if (entry) {
      const reason = decideExit(trade, bar.open, bar.time);
      if (reason) return { entry, ...step(), exit: { bar, spot: bar.open, atOpen: true }, reason };
      if (firstTargetReached(trade, bar.open)) {
        partial = { bar, spot: bar.open, atOpen: true };
        trade.target1Done = true;
      }
    } else {
      const decision = decideWaiting(trade, bar.open, bar.time);
      if (decision !== 'ENTER' && decision !== 'WAIT') return null;
      if (decision === 'ENTER') {
        entry = { bar, spot: bar.open, atOpen: true };
        enteredInside = trade.entryType === 'MARKET';
      }
      else if (chasing(trade, bar.open)) {
        // Opened past the chase line: bought only when the index comes back to it, at that line.
        const level = entryChaseLevel(trade)!;
        if (!chasing(trade, worst) || worst === level) {
          entry = { bar, spot: level, atOpen: false };
          enteredInside = true;
          // The best price of this minute may be from before the entry. The close is not.
          best = bar.close;
        } else if (decideWaiting(trade, best, bar.time) !== 'WAIT') return null;
        else continue;
      } else if (entryReached(trade, trade.entryType === 'LIMIT' ? worst : best)) {
        entry = { bar, spot: setup.entry, atOpen: false };
        enteredInside = true;
        // The index moved towards a limit order first, so its best price may be from before the entry. The close is not.
        if (trade.entryType === 'LIMIT') best = bar.close;
      } else if (decideWaiting(trade, worst, bar.time) !== 'WAIT') return null;
      else continue;
    }
    const held = entry;
    const exitAtStop = (): FollowedTrade | null => {
      const reason = decideExit(trade, worst, bar.time);
      return reason === 'STOP_LOSS' || reason === 'BREAKEVEN' || reason === 'TRAILING_STOP'
        ? { entry: held, ...step(), exit: { bar, spot: currentStop(trade), atOpen: false }, reason } : null;
    };
    const stop = exitAtStop();
    if (stop) return stop;
    if (firstTargetReached(trade, best)) {
      partial = { bar, spot: setup.target1!, atOpen: false };
      trade.target1Done = true;
      // In the minute of the entry the index was at the entry anyway, so that says nothing about a return to it.
      const breakeven = enteredInside ? null : exitAtStop();
      if (breakeven) return breakeven;
    }
    if (decideExit(trade, best, bar.time) === 'TARGET') {
      return { entry, ...step(), exit: { bar, spot: setup.target!, atOpen: false }, reason: 'TARGET' };
    }
    // From the next minute on: the order of prices inside this one is unknown.
    trade.trailStop = nextTrailStop(trade, best) ?? trade.trailStop;
  }
  return entry ? 'NO_DATA' : null;
}

/**
 * Follows a setup whose strategy has its own exits. It is bought at the first minute after the setup candle `from`.
 * A part is sold at the first minute after the candle that says so; the stop, the user's target and 15:15 sell
 * everything left. With a first target (SL trail) half of the lots, in whole lots, is sold there and the stop moves to
 * the entry. When one minute touches both the stop and the target, the stop counts.
 */
function followParts(
  partExits: NonNullable<Strategy['partExits']>, setup: Setup, from: number, candles: Bar[], size: number, minutes: Bar[],
  lots: number,
): Followed {
  const knownAt = candles[from].time + size;
  const trade = asTrade(setup, istClock(knownAt).day);
  const parts: NonNullable<FollowedTrade['parts']> = [];
  let partial: Fill | undefined;
  let broken: string[] = [];
  let entry: Fill | null = null;
  let next = from + 1;
  const finish = (fill: Fill, reason: string): FollowedTrade => {
    parts.push({ fill, reason, lots: lots - parts.reduce((sum, part) => sum + part.lots, 0) });
    return { entry: entry!, ...(partial ? { partial } : {}), parts, exit: fill, reason };
  };
  const step = (fill: Fill) => {
    partial = fill;
    trade.target1Done = true;
    const half = Math.floor(lots / 2);
    if (half) parts.push({ fill, reason: 'TARGET_1', lots: half });
  };
  for (const bar of minutes) {
    if (bar.time < knownAt) continue;
    const open: Fill = { bar, spot: bar.open, atOpen: true };
    let enteredNow = true;
    if (!entry) {
      if (decideWaiting(trade, bar.open, bar.time) !== 'ENTER') return null;
      entry = open;
      // Bought beyond the target already: sold at once, as the live engine does.
      if (decideExit(trade, bar.open, bar.time) === 'TARGET') return finish(open, 'TARGET');
    } else {
      const reason = decideExit(trade, bar.open, bar.time);
      if (reason) return finish(open, reason);
      enteredNow = false;
      for (; next < candles.length && candles[next].time + size <= bar.time; next += 1) {
        const read = readCandle(partExits(candles, next, setup.side), broken, parts.length, partsOf(lots));
        if (read.last) return finish(open, read.last);
        broken = read.broken;
        for (const part of read.due) parts.push({ fill: open, reason: part, lots: lotsOfPart(lots, parts.length) });
      }
      if (firstTargetReached(trade, bar.open)) step(open);
    }
    const worst = setup.side === 'BUY' ? bar.low : bar.high;
    const atStop = () => {
      const reason = decideExit(trade, worst, bar.time);
      return reason === 'STOP_LOSS' || reason === 'BREAKEVEN' ? finish({ bar, spot: currentStop(trade), atOpen: false }, reason) : null;
    };
    const stop = atStop();
    if (stop) return stop;
    const best = setup.side === 'BUY' ? bar.high : bar.low;
    if (firstTargetReached(trade, best)) {
      step({ bar, spot: setup.target1!, atOpen: false });
      // In the minute of the entry the index was at the entry anyway.
      const breakeven = enteredNow ? null : atStop();
      if (breakeven) return breakeven;
    }
    if (decideExit(trade, best, bar.time) === 'TARGET') return finish({ bar, spot: setup.target!, atOpen: false }, 'TARGET');
  }
  return entry ? 'NO_DATA' : null;
}

/**
 * The option's price when the index was at `fill`. Inside a minute it is placed in the option's real
 * high-low range where the index was in its own range (reversed for a put).
 */
export function optionPrice(option: Bar, fill: Fill, type: 'CE' | 'PE'): number {
  if (fill.atOpen) return option.open;
  const range = fill.bar.high - fill.bar.low;
  const up = range > 0 ? Math.min(1, Math.max(0, (fill.spot - fill.bar.low) / range)) : 0.5;
  const price = option.low + (option.high - option.low) * (type === 'CE' ? up : 1 - up);
  return Math.round(Math.round(price / 0.05) * 5) / 100;
}
