import { detectFairValueGaps, detectSwings } from '../smc/smc-detect';
import { SMC_DEFAULTS } from '../smc/smc.types';

/**
 * The three FVG entries, shared by the gold and the India strategy (closed candles only).
 *
 * FVG: three candles where the third leaves a gap to the first and the middle one is a big candle.
 * PULLBACK: the price comes back into the FVG and a candle in the FVG's direction closes beyond its middle.
 * BREAKAWAY: the FVG's big candle closed beyond the last swing and the next three candles stay out of the FVG; the
 *   entry is the break of those three candles.
 * IFVG: a candle closes through the FVG, which then works the other way: the same retest and confirmation there.
 */
export type FvgEntryKind = 'PULLBACK' | 'BREAKAWAY' | 'IFVG';

export interface FvgBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface FvgZone {
  lower: number;
  upper: number;
  /** Start of the FVG's first candle. */
  startTime: number;
}

export interface FvgSignal {
  kind: FvgEntryKind;
  side: 'BUY' | 'SELL';
  /** The candle that completed the setup. */
  index: number;
  time: number;
  /** STOP: only when the price breaks the entry. MARKET: at the close of that candle. */
  entryType: 'MARKET' | 'STOP';
  entry: number;
  stopLoss: number;
  zone: FvgZone;
}

export interface FvgRules {
  periodSec: number;
  /** Smallest FVG, in price. */
  minWidth: number;
  /** Added beyond the zone (or beyond the three breakaway candles) for the stop. */
  stopBuffer: number;
  /** An FVG, and later its IFVG, is watched for this many candles. */
  expiryCandles: number;
  /** Only FVGs and entries at or after this time, so an overnight gap is never an FVG. */
  fromTime?: number;
}

/** Candles that must stay out of the FVG before a breakaway entry. */
export const BREAKAWAY_CANDLES = 3;
const SWING = 3;

export function findFvgSignals(bars: FvgBar[], rules: FvgRules): FvgSignal[] {
  const { periodSec, minWidth, stopBuffer, expiryCandles, fromTime } = rules;
  const gaps = detectFairValueGaps(bars, periodSec, { ...SMC_DEFAULTS, minFvgTicks: minWidth, tickSize: 1 })
    .filter((gap) => fromTime === undefined || gap.startTime >= fromTime);
  if (!gaps.length) return [];
  const swings = detectSwings(bars, periodSec, SWING, SWING);
  const signals: FvgSignal[] = [];

  for (const gap of gaps) {
    const { lower, upper, midpoint } = gap;
    const zone: FvgZone = { lower, upper, startTime: gap.startTime };
    const formed = gap.displacementIndex + 1;
    const touches = (bar: FvgBar) => bar.low <= upper && bar.high >= lower;
    const confirms = (bar: FvgBar, buy: boolean) =>
      (buy ? bar.close > bar.open && bar.close > midpoint : bar.close < bar.open && bar.close < midpoint);
    const add = (kind: FvgEntryKind, buy: boolean, index: number, entry: number, stop: number) => signals.push({
      kind, side: buy ? 'BUY' : 'SELL', index, time: bars[index].time, entryType: kind === 'BREAKAWAY' ? 'STOP' : 'MARKET',
      entry, stopLoss: buy ? stop - stopBuffer : stop + stopBuffer, zone,
    });

    // The FVG itself.
    const buy = gap.direction === 'BULL';
    let pulledBack = false;
    let touched = false;
    let inverted = -1;
    for (let i = formed + 1; i < bars.length && i <= formed + expiryCandles; i += 1) {
      const bar = bars[i];
      if (buy ? bar.close < lower : bar.close > upper) {
        inverted = i;
        break;
      }
      if (touches(bar)) {
        touched = true;
        if (!pulledBack && confirms(bar, buy)) {
          pulledBack = true;
          add('PULLBACK', buy, i, bar.close, buy ? lower : upper);
        }
      }
      if (i === formed + BREAKAWAY_CANDLES && !touched && brokeSwing(bars, swings, gap.displacementIndex, buy)) {
        const held = bars.slice(formed + 1, i + 1);
        const high = Math.max(...held.map((one) => one.high));
        const low = Math.min(...held.map((one) => one.low));
        add('BREAKAWAY', buy, i, buy ? high : low, buy ? low : high);
      }
    }
    if (inverted < 0) continue;

    // Closed through: the zone now works the other way, until a close back through it.
    for (let i = inverted + 1; i < bars.length && i <= inverted + expiryCandles; i += 1) {
      const bar = bars[i];
      if (buy ? bar.close > upper : bar.close < lower) break;
      if (!touches(bar) || !confirms(bar, !buy)) continue;
      add('IFVG', !buy, i, bar.close, buy ? upper : lower);
      break;
    }
  }
  // On the same candle the newest zone comes first.
  return signals.sort((a, b) => a.index - b.index || b.zone.startTime - a.zone.startTime);
}

/** Whether the candle closed beyond the newest swing known before it, which the candle before had not. */
function brokeSwing(bars: FvgBar[], swings: ReturnType<typeof detectSwings>, index: number, up: boolean): boolean {
  for (let i = swings.length - 1; i >= 0; i -= 1) {
    const swing = swings[i];
    if (swing.confirmIndex >= index || swing.kind !== (up ? 'HIGH' : 'LOW')) continue;
    const [before, now] = [bars[index - 1].close, bars[index].close];
    return up ? before <= swing.price && now > swing.price : before >= swing.price && now < swing.price;
  }
  return false;
}
