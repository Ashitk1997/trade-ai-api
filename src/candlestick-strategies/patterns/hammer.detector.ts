import {
  candleBody,
  isBullish,
  lowerWick,
  recentBearishMove,
  smallRealBody,
  upperWick,
} from '../core/candle-math.util';
import { DetectedPattern, PatternDetectionContext } from '../candlestick-strategy.types';

/** Hammer pattern on bar `i`; confirmation requires bar `i+1` closed bullish when scanning at `closedIndex >= i+1`. */
export function detectHammerAt(ctx: PatternDetectionContext, hammerIndex: number): DetectedPattern | null {
  const bar = ctx.bars[hammerIndex];
  if (!smallRealBody(bar)) return null;
  const body = Math.max(candleBody(bar), ctx.pipSize * 0.01);
  if (lowerWick(bar) < body * 2) return null;
  if (upperWick(bar) > body) return null;

  const confirmed = ctx.closedIndex >= hammerIndex + 1;
  if (!confirmed) return null;
  const confirmBar = ctx.bars[hammerIndex + 1];
  if (!isBullish(confirmBar)) return null;

  const preferContext = recentBearishMove(ctx.bars, hammerIndex, 5);

  return {
    strategyId: 'HAMMER',
    signalType: 'BUY',
    patternBarIndices: [hammerIndex],
    patternHigh: bar.high,
    patternLow: bar.low,
    entryTriggerPrice: bar.high,
    patternDetectedAt: confirmBar.time,
    needsNextCandleConfirmation: true,
    metadata: { preferContext },
  };
}

export function detectHammer(ctx: PatternDetectionContext): DetectedPattern | null {
  const i = ctx.closedIndex;
  if (i < 1) return null;
  return detectHammerAt(ctx, i - 1);
}