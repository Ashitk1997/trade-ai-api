import { PriceBar } from '../strategy.types';
import { loadXauusdMrpcScalpBarSet, trendFromEma } from './xauusd-mrpc-scalp.strategy';
import { XAUUSD_MRPC_TF } from './xauusd-mrpc-scalp.types';

const DAY = 86_400;

describe('XAUUSD MRPC D1 trend', () => {
  it.each([
    ['BULLISH', 5],
    ['BEARISH', -5],
  ])('live history is long enough to read a %s daily trend', async (trend, step) => {
    const now = 1_700_000_000;
    const set = await loadXauusdMrpcScalpBarSet(async (timeframe, maxBars): Promise<PriceBar[]> => {
      if (timeframe !== XAUUSD_MRPC_TF.D1) return [];
      return Array.from({ length: maxBars }, (_, i) => {
        const close = 4_000 + i * step;
        return { time: now - (maxBars - i) * DAY + 60, open: close, high: close + 1, low: close - 1, close };
      });
    }, now);
    expect(trendFromEma(set.d1)).toBe(trend);
  });
});
