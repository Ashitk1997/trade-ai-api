import { PriceBar } from '../strategy.types';
import {
  FairValueGap,
  LiquiditySweep,
  OrderBlock,
  SmcDirection,
  SmcParams,
  StructureEvent,
  SwingPoint,
} from './smc.types';

export function barCloseTime(bar: PriceBar, periodSec: number): number {
  return bar.time + periodSec;
}

/** Drop candles that have not closed by `nowSec`. */
export function completedBars(bars: PriceBar[], periodSec: number, nowSec: number): PriceBar[] {
  return bars.filter((bar) => bar.time + periodSec <= nowSec);
}

export function candleBody(bar: PriceBar): number {
  return Math.abs(bar.close - bar.open);
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2;
  return sorted[mid];
}

export function isDisplacement(
  bars: PriceBar[],
  index: number,
  multiplier: number,
  direction: SmcDirection,
): boolean {
  if (index < 20 || index >= bars.length) return false;
  const bar = bars[index];
  const bullish = bar.close > bar.open;
  const bearish = bar.close < bar.open;
  if (direction === 'BULL' && !bullish) return false;
  if (direction === 'BEAR' && !bearish) return false;
  const previous = bars.slice(index - 20, index).map(candleBody);
  const threshold = multiplier * median(previous);
  return candleBody(bar) >= threshold && threshold > 0;
}

export function detectSwings(
  bars: PriceBar[],
  periodSec: number,
  left: number,
  right: number,
): SwingPoint[] {
  const swings: SwingPoint[] = [];
  const wing = Math.max(1, left);
  const confirmWing = Math.max(1, right);
  for (let i = wing; i < bars.length - confirmWing; i += 1) {
    let high = true;
    let low = true;
    for (let j = i - wing; j <= i + confirmWing; j += 1) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) high = false;
      if (bars[j].low <= bars[i].low) low = false;
    }
    const confirmIndex = i + confirmWing;
    const confirmTime = barCloseTime(bars[confirmIndex], periodSec);
    if (high) {
      swings.push({
        id: `H-${bars[i].time}`,
        index: i,
        confirmIndex,
        time: bars[i].time,
        confirmTime,
        price: bars[i].high,
        kind: 'HIGH',
      });
    }
    if (low) {
      swings.push({
        id: `L-${bars[i].time}`,
        index: i,
        confirmIndex,
        time: bars[i].time,
        confirmTime,
        price: bars[i].low,
        kind: 'LOW',
      });
    }
  }
  return swings;
}

/**
 * BOS continues the confirmed bias. The first close through a swing, or a close
 * against the current bias, is a CHOCH. A later break in the new direction is a BOS.
 */
export function detectStructure(
  bars: PriceBar[],
  swings: SwingPoint[],
  periodSec: number,
): StructureEvent[] {
  const events: StructureEvent[] = [];
  const broken = new Set<string>();
  let bias: SmcDirection | 'NONE' = 'NONE';

  for (let i = 0; i < bars.length; i += 1) {
    const known = swings.filter((swing) => swing.confirmIndex <= i && !broken.has(swing.id));
    const lastHigh = [...known].reverse().find((swing) => swing.kind === 'HIGH');
    const lastLow = [...known].reverse().find((swing) => swing.kind === 'LOW');
    const close = bars[i].close;
    const confirmTime = barCloseTime(bars[i], periodSec);

    if (lastHigh && close > lastHigh.price) {
      const direction: SmcDirection = 'BULL';
      const kind = bias === 'BULL' ? 'BOS' : 'CHOCH';
      events.push({
        id: `${kind}-BULL-${bars[i].time}`,
        kind,
        direction,
        barIndex: i,
        confirmTime,
        breakPrice: close,
        brokenSwingId: lastHigh.id,
      });
      broken.add(lastHigh.id);
      bias = 'BULL';
    } else if (lastLow && close < lastLow.price) {
      const direction: SmcDirection = 'BEAR';
      const kind = bias === 'BEAR' ? 'BOS' : 'CHOCH';
      events.push({
        id: `${kind}-BEAR-${bars[i].time}`,
        kind,
        direction,
        barIndex: i,
        confirmTime,
        breakPrice: close,
        brokenSwingId: lastLow.id,
      });
      broken.add(lastLow.id);
      bias = 'BEAR';
    }
  }
  return events;
}

export function confirmedBias(
  events: StructureEvent[],
  asOf: number,
): SmcDirection | 'NONE' {
  let bias: SmcDirection | 'NONE' = 'NONE';
  for (const event of events) {
    if (event.confirmTime > asOf) break;
    if (event.kind === 'BOS') bias = event.direction;
    else if (bias !== 'NONE' && event.direction !== bias) bias = 'NONE';
  }
  return bias;
}

export function dealingRange(
  swings: SwingPoint[],
  asOf: number,
): { high: number; low: number; mid: number; confirmTime: number } | undefined {
  const known = swings.filter((swing) => swing.confirmTime <= asOf);
  const high = [...known].reverse().find((swing) => swing.kind === 'HIGH');
  const low = [...known].reverse().find((swing) => swing.kind === 'LOW');
  if (!high || !low || high.price <= low.price) return undefined;
  return {
    high: high.price,
    low: low.price,
    mid: (high.price + low.price) / 2,
    confirmTime: Math.max(high.confirmTime, low.confirmTime),
  };
}

export function detectSweeps(bars: PriceBar[], swings: SwingPoint[], periodSec: number): LiquiditySweep[] {
  const sweeps: LiquiditySweep[] = [];
  for (const swing of swings) {
    for (let i = swing.confirmIndex + 1; i < bars.length; i += 1) {
      const bar = bars[i];
      if (swing.kind === 'LOW' && bar.low < swing.price && bar.close > swing.price) {
        sweeps.push({
          id: `SSL-${swing.id}-${bar.time}`,
          direction: 'SELL_SIDE',
          swingId: swing.id,
          level: swing.price,
          extreme: bar.low,
          barIndex: i,
          confirmTime: barCloseTime(bar, periodSec),
        });
        break;
      }
      if (swing.kind === 'HIGH' && bar.high > swing.price && bar.close < swing.price) {
        sweeps.push({
          id: `BSL-${swing.id}-${bar.time}`,
          direction: 'BUY_SIDE',
          swingId: swing.id,
          level: swing.price,
          extreme: bar.high,
          barIndex: i,
          confirmTime: barCloseTime(bar, periodSec),
        });
        break;
      }
    }
  }
  return sweeps.sort((a, b) => a.confirmTime - b.confirmTime);
}

export function detectFairValueGaps(bars: PriceBar[], periodSec: number, params: SmcParams): FairValueGap[] {
  const gaps: FairValueGap[] = [];
  const minWidth = params.minFvgTicks * params.tickSize;
  for (let i = 0; i < bars.length - 2; i += 1) {
    const first = bars[i];
    const middle = i + 1;
    const third = bars[i + 2];
    if (third.low > first.high && isDisplacement(bars, middle, params.displacementMultiplier, 'BULL')) {
      const lower = first.high;
      const upper = third.low;
      if (upper - lower >= minWidth) {
        gaps.push({
          id: `FVG-BULL-${third.time}`,
          direction: 'BULL',
          lower,
          upper,
          midpoint: (lower + upper) / 2,
          startTime: first.time,
          confirmTime: barCloseTime(third, periodSec),
          displacementIndex: middle,
          invalidated: false,
        });
      }
    }
    if (third.high < first.low && isDisplacement(bars, middle, params.displacementMultiplier, 'BEAR')) {
      const lower = third.high;
      const upper = first.low;
      if (upper - lower >= minWidth) {
        gaps.push({
          id: `FVG-BEAR-${third.time}`,
          direction: 'BEAR',
          lower,
          upper,
          midpoint: (lower + upper) / 2,
          startTime: first.time,
          confirmTime: barCloseTime(third, periodSec),
          displacementIndex: middle,
          invalidated: false,
        });
      }
    }
  }
  return gaps;
}

export function detectOrderBlocks(
  bars: PriceBar[],
  events: StructureEvent[],
  periodSec: number,
  params: SmcParams,
): OrderBlock[] {
  const blocks: OrderBlock[] = [];
  for (const event of events) {
    if (!isDisplacement(bars, event.barIndex, params.displacementMultiplier, event.direction)) continue;
    for (let j = event.barIndex - 1; j >= 0; j -= 1) {
      const candle = bars[j];
      const bearish = candle.close < candle.open;
      const bullish = candle.close > candle.open;
      if (event.direction === 'BULL' && bearish) {
        blocks.push({
          id: `OB-BULL-${candle.time}`,
          direction: 'BULL',
          lower: candle.low,
          upper: candle.high,
          barIndex: j,
          confirmTime: barCloseTime(bars[event.barIndex], periodSec),
          eventId: event.id,
        });
        break;
      }
      if (event.direction === 'BEAR' && bullish) {
        blocks.push({
          id: `OB-BEAR-${candle.time}`,
          direction: 'BEAR',
          lower: candle.low,
          upper: candle.high,
          barIndex: j,
          confirmTime: barCloseTime(bars[event.barIndex], periodSec),
          eventId: event.id,
        });
        break;
      }
    }
  }
  return blocks;
}

export function orderBlockInvalidated(bars: PriceBar[], block: OrderBlock, beforeTime: number, periodSec: number): boolean {
  for (let i = block.barIndex + 1; i < bars.length; i += 1) {
    const closeTime = barCloseTime(bars[i], periodSec);
    if (closeTime > beforeTime) break;
    if (block.direction === 'BULL' && bars[i].close < block.lower) return true;
    if (block.direction === 'BEAR' && bars[i].close > block.upper) return true;
  }
  return false;
}

export function overlapsZone(price: number, lower: number, upper: number, tolerance: number): boolean {
  return price >= lower - tolerance && price <= upper + tolerance;
}
