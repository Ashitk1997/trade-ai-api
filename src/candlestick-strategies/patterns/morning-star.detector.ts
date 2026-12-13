import { bodyBottom, bodyTop, isBearish, isBullish, smallRealBody, stronglyBearish } from '../core/candle-math.util';
import { DetectedPattern, PatternDetectionContext } from '../candlestick-strategy.types';

export function detectMorningStar(ctx: PatternDetectionContext): DetectedPattern | null {
  const i = ctx.closedIndex;
  if (i < 2) return null;
  const c1 = ctx.bars[i - 2];
  const c2 = ctx.bars[i - 1];
  const c3 = ctx.bars[i];
  if (!stronglyBearish(c1) || !smallRealBody(c2) || !isBullish(c3)) return null;

  const c1Mid = (bodyTop(c1) + bodyBottom(c1)) / 2;
  if (c3.close <= c1Mid) return null;

  const patternLow = Math.min(c1.low, c2.low, c3.low);
  const patternHigh = Math.max(c1.high, c2.high, c3.high);

  return {
    strategyId: 'MORNING_STAR',
    signalType: 'BUY',
    patternBarIndices: [i - 2, i - 1, i],
    patternHigh,
    patternLow,
    entryTriggerPrice: c3.high,
    patternDetectedAt: c3.time,
    needsNextCandleConfirmation: false,
  };
}