import { CandlestickStrategyId, DetectedPattern, PatternDetectionContext } from '../candlestick-strategy.types';
import { detectBearishEngulfing } from './bearish-engulfing.detector';
import { detectBullishEngulfing } from './bullish-engulfing.detector';
import { detectEveningStar } from './evening-star.detector';
import { detectHammer } from './hammer.detector';
import { detectMorningStar } from './morning-star.detector';
import { detectShootingStar } from './shooting-star.detector';

export type PatternDetectorFn = (ctx: PatternDetectionContext) => DetectedPattern | null;

const DETECTORS: Record<CandlestickStrategyId, PatternDetectorFn> = {
  BULLISH_ENGULFING: detectBullishEngulfing,
  MORNING_STAR: detectMorningStar,
  HAMMER: detectHammer,
  BEARISH_ENGULFING: detectBearishEngulfing,
  EVENING_STAR: detectEveningStar,
  SHOOTING_STAR: detectShootingStar,
};

export function detectPattern(strategyId: CandlestickStrategyId, ctx: PatternDetectionContext): DetectedPattern | null {
  return DETECTORS[strategyId](ctx);
}