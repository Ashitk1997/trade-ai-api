import { bodyBottom, bodyTop, isBearish, isBullish, smallRealBody, stronglyBullish } from '../core/candle-math.util';
import { DetectedPattern, PatternDetectionContext } from '../candlestick-strategy.types';

export function detectEveningStar(ctx: PatternDetectionContext): DetectedPattern | null {
  const i = ctx.closedIndex;
  if (i < 2) return null;
  const c1 = ctx.bars[i - 2];
  const c2 = ctx.bars[i - 1];
  const c3 = ctx.bars[i];
  if (!stronglyBullish(c1) || !smallRealBody(c2) || !isBearish(c3)) return null;

  const c1Mid = (bodyTop(c1) + bodyBottom(c1)) / 2;
  if (c3.close >= c1Mid) return null;

  const patternLow = Math.min(c1.low, c2.low, c3.low);
  const patternHigh = Math.max(c1.high, c2.high, c3.high);

  return {
    strategyId: 'EVENING_STAR',
    signalType: 'SELL',
    patternBarIndices: [i - 2, i - 1, i],
    patternHigh,
    patternLow,
    entryTriggerPrice: c3.low,
    patternDetectedAt: c3.time,
    needsNextCandleConfirmation: false,
  };
}