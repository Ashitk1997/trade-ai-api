import { Injectable } from '@nestjs/common';
import { PriceBar } from '../../strategies/strategy.types';
import { swingPivots } from '../../strategies/breakout-retest-fib.strategy';

export interface ConfirmedSwingPoint {
  index: number;
  price: number;
  kind: 'high' | 'low';
  time: number;
}

@Injectable()
export class SwingDetectionService {
  /**
   * Confirmed swing highs/lows up to `beforeIndex` (exclusive of future bars).
   * Pivot is confirmed only when `beforeIndex` is at least `rightBars` past the pivot index.
   */
  listConfirmedSwings(bars: PriceBar[], beforeIndex: number, leftBars: number, rightBars: number): ConfirmedSwingPoint[] {
    const left = Math.max(1, leftBars);
    const right = Math.max(1, rightBars);
    const end = beforeIndex - right;
    if (end < left) return [];
    const highs = swingPivots(bars, 0, end, left, 'resistance');
    const lows = swingPivots(bars, 0, end, left, 'support');
    const out: ConfirmedSwingPoint[] = [];
    for (let i = left; i <= end; i += 1) {
      const hi = bars[i].high;
      const lo = bars[i].low;
      if (highs.includes(hi)) {
        out.push({ index: i, price: hi, kind: 'high', time: bars[i].time });
      }
      if (lows.includes(lo)) {
        out.push({ index: i, price: lo, kind: 'low', time: bars[i].time });
      }
    }
    out.sort((a, b) => a.index - b.index);
    return out;
  }

  nearestSwingHighAbove(bars: PriceBar[], entryPrice: number, beforeIndex: number, left: number, right: number): number | null {
    const swings = this.listConfirmedSwings(bars, beforeIndex, left, right)
      .filter((s) => s.kind === 'high' && s.price > entryPrice);
    if (!swings.length) return null;
    swings.sort((a, b) => a.price - b.price);
    return swings[0].price;
  }

  nearestSwingLowBelow(bars: PriceBar[], entryPrice: number, beforeIndex: number, left: number, right: number): number | null {
    const swings = this.listConfirmedSwings(bars, beforeIndex, left, right)
      .filter((s) => s.kind === 'low' && s.price < entryPrice);
    if (!swings.length) return null;
    swings.sort((a, b) => b.price - a.price);
    return swings[0].price;
  }
}