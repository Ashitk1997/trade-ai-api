import { BACKTEST_PRESETS, buildBacktestReport, formatIst } from './backtest-report';
import { PriceBar } from './strategy.types';

const OFFSET = 2 * 3_600;

function report(withUtc: boolean) {
  const closes = Array.from({ length: 220 }, (_, i) => 180 - i * 0.35);
  for (let i = 1; i <= 40; i += 1) closes.push(closes[219] + i * 1.2);
  const bars: PriceBar[] = closes.map((close, i) => {
    const time = 1_700_000_000 + i * 300;
    return { time, ...(withUtc ? { timeUtc: time - OFFSET } : {}), open: close, high: close + 0.4, low: close - 0.4, close };
  });
  return buildBacktestReport({
    preset: BACKTEST_PRESETS[0], symbol: 'XAUUSD',
    params: { fastPeriod: 20, slowPeriod: 50, emaTargetPeriod: 200, stopLossPoints: 10 },
    bars, fromDate: '2023-11-01', toDate: '2024-01-01',
    fromSec: bars[0].time - 86_400, toSec: bars[bars.length - 1].time + 300,
    lots: 0.02, usdInr: 1, rateSource: 'manual', spread: 0, slippage: 0,
    exitMode: 'ALL', loadedAt: '2026-12-15T00:00:00.000Z',
  });
}

describe('backtest report with broker server time', () => {
  it('shows real IST and keeps the trades and P/L the same', () => {
    const raw = report(false);
    const fixed = report(true);
    expect(raw.trades.length).toBeGreaterThan(0);
    expect(fixed.trades.map((t) => t.timeIst)).toEqual(raw.trades.map((t) => formatIst(t.time - OFFSET)));
    expect(fixed.summary).toEqual(raw.summary);
    expect(fixed.dataHealth.lastClosedCandle).toBe(formatIst(1_700_000_000 + 259 * 300 - OFFSET));
  });
});
