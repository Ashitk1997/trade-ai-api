import { backtestPriceHistoryQuery, backtestTimeframeLabel, barPeriodSeconds } from './backtest-report';
import { loadSweepBarSet, resolveLiquiditySweepMode } from './liquidity-sweep.strategy';
import { MT5_TF } from './mt5-timeframes';
import { PD_FVG_D1_TF } from './pd-fvg-fib-vp.strategy';
import { yahooIntervalAndRange } from './public-market-bars.util';
import { resolveSmcBacktestBars } from './smc/smc-gold.strategy';
import { mt5PeriodSeconds, reconcileChartTimeframe } from './strategy-bar-timeframe.util';
import { XAUUSD_MRPC_TF } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';

const DAY = 86_400;

describe('MT5 timeframe codes', () => {
  it.each([
    [16385, 'H1', 3_600],
    [16388, 'H4', 14_400],
    [16390, 'H6', 21_600],
    [16392, 'H8', 28_800],
    [16396, 'H12', 43_200],
    [16408, 'D1', DAY],
    [32769, 'W1', 7 * DAY],
    [49153, 'MN1', 30 * DAY],
  ])('%i is %s', (code, label, seconds) => {
    expect(mt5PeriodSeconds(code)).toBe(seconds);
    expect(barPeriodSeconds(code)).toBe(seconds);
    expect(backtestTimeframeLabel(code)).toBe(label);
  });

  it('uses 16408 for every daily series', async () => {
    expect([MT5_TF.D1, XAUUSD_MRPC_TF.D1, PD_FVG_D1_TF]).toEqual([16408, 16408, 16408]);

    const loaded: number[] = [];
    await loadSweepBarSet(async (tf) => {
      loaded.push(tf);
      return [];
    });
    expect(loaded).toContain(16408);
    expect(loaded).not.toContain(16390);

    const daily = [{ time: DAY, open: 1, high: 1, low: 1, close: 1 }];
    const empty = { m5: [], m15: [], h1: [], h4: [] };
    expect(await resolveSmcBacktestBars(empty, 16408, async (tf) => (tf === 16408 ? daily : []))).toBe(daily);
  });

  it('sizes the daily history window in days', () => {
    const to = 1_700_000_000;
    expect(backtestPriceHistoryQuery(to - DAY, to, 16408, 90).fromTime).toBe(to - 91 * DAY);
  });

  it('keeps D1 when the candles are daily', () => {
    const bars = Array.from({ length: 20 }, (_, i) => ({ time: DAY * (i + 1), open: 1, high: 1, low: 1, close: 1 }));
    expect(reconcileChartTimeframe(16408, bars)).toBe(16408);
  });

  it('keeps sweep sessions saved with the old D1 code on daily, not M15', () => {
    expect(resolveLiquiditySweepMode(16408)).toBe('D1');
    expect(resolveLiquiditySweepMode(16390)).toBe('D1');
  });

  it('requests daily public candles only for D1', () => {
    expect(yahooIntervalAndRange(16408, 300).interval).toBe('1d');
    expect(yahooIntervalAndRange(16390, 300).interval).toBe('60m');
  });
});
