import {
  candleBody,
  isBearish,
  lowerWick,
  recentBullishMove,
  smallRealBody,
  upperWick,
} from '../core/candle-math.util';
import { DetectedPattern, PatternDetectionContext } from '../candlestick-strategy.types';

export function detectShootingStarAt(ctx: PatternDetectionContext, starIndex: number): DetectedPattern | null {
  const bar = ctx.bars[starIndex];
  if (!smallRealBody(bar)) return null;
  const body = Math.max(candleBody(bar), ctx.pipSize * 0.01);
  if (upperWick(bar) < body * 2) return null;
  if (lowerWick(bar) > body) return null;

  const confirmed = ctx.closedIndex >= starIndex + 1;
  if (!confirmed) return null;
  const confirmBar = ctx.bars[starIndex + 1];
  if (!isBearish(confirmBar)) return null;

  const preferContext = recentBullishMove(ctx.bars, starIndex, 5);

  return {
    strategyId: 'SHOOTING_STAR',
    signalType: 'SELL',
    patternBarIndices: [starIndex],
    patternHigh: bar.high,
    patternLow: bar.low,
    entryTriggerPrice: bar.low,
    patternDetectedAt: confirmBar.time,
    needsNextCandleConfirmation: true,
    metadata: { preferContext },
  };
}

export function detectShootingStar(ctx: PatternDetectionContext): DetectedPattern | null {
  const i = ctx.closedIndex;
  if (i < 1) return null;
  return detectShootingStarAt(ctx, i - 1);
}