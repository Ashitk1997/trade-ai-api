import { buildBacktestReport, resolveBacktestRunPreset } from './backtest-report';
import { mergeStrategyParams } from './strategy-catalog';
import type { PriceBar, StrategyId } from './strategy.types';

/** Gold-like M5 candles, the same every run; the strategy gets them as M15. */
function walk(count: number): PriceBar[] {
  let seed = 7;
  const random = () => { seed = (seed * 16_807) % 2_147_483_647; return seed / 2_147_483_647; };
  let price = 2_000;
  return Array.from({ length: count }, (_, i) => {
    const open = price;
    const close = open + (random() - 0.5) * 5 + Math.sin(i / 120) * 0.5;
    price = close;
    return { time: 1_767_571_200 + i * 300, open, high: Math.max(open, close) + random(), low: Math.min(open, close) - random(), close };
  });
}
const m5 = walk(4_500);
const m15 = Array.from({ length: m5.length / 3 }, (_, i): PriceBar => {
  const part = m5.slice(i * 3, i * 3 + 3);
  return { time: part[0].time, open: part[0].open, close: part[2].close, high: Math.max(...part.map((b) => b.high)), low: Math.min(...part.map((b) => b.low)) };
});

const report = (strategyId: StrategyId, extra: Partial<Parameters<typeof buildBacktestReport>[0]> = {}) => buildBacktestReport({
  preset: { ...resolveBacktestRunPreset(strategyId), timeframe: 15 }, symbol: 'XAUUSD', params: mergeStrategyParams(strategyId, {}), bars: m15,
  fromDate: '2000-01-01', toDate: '2100-01-01', fromSec: 0, toSec: m15[m15.length - 1].time + 900, lots: 0.01, usdInr: 1, rateSource: 'manual',
  spread: 0, slippage: 0, exitMode: 'TP1', loadedAt: '2026-12-15T00:00:00.000Z', ...extra,
});
const original = (result: ReturnType<typeof report>) => {
  const { realistic: _summary, ...summary } = result.summary;
  return JSON.stringify([summary, result.trades.map(({ realistic: _trade, ...trade }) => trade)]);
};

describe('realistic result of the backtest report', () => {
  const finer = [{ periodSec: 300, bars: m5 }];

  it.each(['EMA_CROSS', 'BREAKOUT_RETEST_FIB'] as StrategyId[])('%s: stands beside the original numbers, which do not change', (strategyId) => {
    const [plain, followed] = [report(strategyId), report(strategyId, { finer })];
    expect(followed.trades.length).toBeGreaterThan(5);
    expect(original(followed)).toBe(original(plain));
    const ended = followed.trades.filter((trade) => trade.realistic && trade.realistic.exit !== 'OPEN');
    expect(followed.summary.realistic!.trades).toBe(ended.length);
    expect(followed.summary.realistic!.netPoints).toBeCloseTo(ended.reduce((sum, trade) => sum + trade.realistic!.netPoints, 0), 1);
    expect(followed.realisticNote).toContain('spread of 0.3');
    for (const trade of ended) expect(trade.realistic!.netPoints).toBeLessThanOrEqual(Math.abs(trade.tp1 - trade.entry) - 0.3 + 0.011);
  });

  it('is left out for a symbol the strategy has no levels for', () => {
    const result = report('EMA_CROSS', { finer, symbol: 'EURUSD', brokerSpread: 0.0001 });
    expect(result.trades.length).toBeGreaterThan(5);
    expect(result.summary.realistic).toBeUndefined();
    expect(result.realisticNote).toBeUndefined();
  });

  it('pays the typed spread instead of the usual one, and passes the warning on', () => {
    const result = report('EMA_CROSS', { finer, spread: 0.5, dataWarning: 'M5 candles start late.' });
    expect(result.realisticNote).toContain('spread of 0.5');
    expect(result.dataWarning).toBe('M5 candles start late.');
    expect(report('EMA_CROSS').dataWarning).toBeUndefined();
  });
});
