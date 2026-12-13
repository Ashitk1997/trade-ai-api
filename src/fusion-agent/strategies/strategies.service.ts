import { Injectable } from '@nestjs/common';

export const STRATEGY_NAMES = [
  'LIQUIDITY_SWEEP_REVERSAL',
  'BREAKOUT_RETEST',
  'TREND_PULLBACK',
  'FVG_ORDER_BLOCK',
  'VOLATILITY_EXPANSION',
  'RSI_MACD_DIVERGENCE',
  'RANGE_MEAN_REVERSION',
  'MULTI_TIMEFRAME_CONFLUENCE',
] as const;

@Injectable()
export class StrategiesService {
  list() {
    return STRATEGY_NAMES.map(name => ({
      name,
      status: 'SCAFFOLD',
      note: 'Live scan uses learned journal matches when Settings → Journal → alerts is on.',
    }));
  }
}
