import { findFvgSignals } from '../../strategies/fvg/fvg-entries';
import { istClock, SESSION_OPEN } from '../market/session';
import { Strategy } from './strategy.types';

/** The smallest FVG, as a share of the index: about 5 points on NIFTY at 25,000. */
const MIN_WIDTH = 0.0002;
const EXPIRY_CANDLES = 30;
/** Candles before today that the size of a big candle and the last swing are read from. */
const BEFORE_TODAY = 120;
const REWARD = 2;

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * FVG + IFVG: the same entries as the gold strategy (strategies/fvg/fvg-entries.ts), on today's FVGs only. The whole
 * trade closes at 1:2; TP1 (1:1) is only a message.
 */
export const FVG_IFVG: Strategy = {
  id: 'FVG_IFVG',
  name: 'FVG + IFVG (1:2)',
  summary: 'Three entries from a fair value gap (FVG): a pullback into it, a breakaway when the price does not come back, and an inverse FVG after a candle closes through it. Each needs closed candles. SL beyond the zone, exit at 1:2.',
  side: 'BOTH',
  timeframes: [5, 15],
  defaultSlBuffer: 2,
  oneAtATime: true,
  paperOnly: true,
  fvgEntries: true,
  evaluate(bars, { slBufferPoints, enablePullback, enableBreakaway, enableIfvg }) {
    const off = { PULLBACK: enablePullback === false, BREAKAWAY: enableBreakaway === false, IFVG: enableIfvg === false };
    const newest = bars[bars.length - 1];
    if (!newest) return null;
    const open = istClock(newest.time).midnight + SESSION_OPEN;
    let today = bars.length - 1;
    while (today > 0 && bars[today - 1].time >= open) today -= 1;
    const seen = bars.slice(Math.max(0, today - BEFORE_TODAY));
    // The candle length only names times inside the scan; entries are read by position.
    const periodSec = seen.length > 1 ? seen[seen.length - 1].time - seen[seen.length - 2].time : 300;
    const signal = findFvgSignals(seen, {
      periodSec, minWidth: newest.close * MIN_WIDTH, stopBuffer: slBufferPoints, expiryCandles: EXPIRY_CANDLES, fromTime: open,
    }).find((one) => one.index === seen.length - 1 && !off[one.kind]);
    if (!signal) return null;
    const risk = Math.abs(signal.entry - signal.stopLoss);
    if (!(risk > 0)) return null;
    const sign = signal.side === 'BUY' ? 1 : -1;
    return {
      side: signal.side,
      entryType: signal.entryType,
      entry: round(signal.entry),
      stopLoss: round(signal.stopLoss),
      target: round(signal.entry + sign * risk * REWARD),
      barTime: signal.time,
    };
  },
};
