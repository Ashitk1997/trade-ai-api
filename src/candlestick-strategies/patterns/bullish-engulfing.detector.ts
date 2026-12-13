import { bodyEngulfs, isBearish, isBullish } from '../core/candle-math.util';
import { DetectedPattern, PatternDetectionContext } from '../candlestick-strategy.types';

export function detectBullishEngulfing(ctx: PatternDetectionContext): DetectedPattern | null {
  const i = ctx.closedIndex;
  if (i < 1) return null;
  const prev = ctx.bars[i - 1];
  const cur = ctx.bars[i];
  if (!isBearish(prev) || !isBullish(cur)) return null;
  if (!bodyEngulfs(cur, prev)) return null;

  const patternLow = Math.min(prev.low, cur.low);
  const patternHigh = Math.max(prev.high, cur.high);

  return {
    strategyId: 'BULLISH_ENGULFING',
    signalType: 'BUY',
    patternBarIndices: [i - 1, i],
    patternHigh,
    patternLow,
    entryTriggerPrice: cur.high,
    patternDetectedAt: cur.time,
    needsNextCandleConfirmation: false,
  };
}