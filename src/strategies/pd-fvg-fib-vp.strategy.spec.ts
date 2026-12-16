import {
  bar,
  bothSidesFixture,
  d1,
  day,
  flatBars,
  M15,
  MON,
  TUE,
} from '../liquidity-sweep-fvg/core/__fixtures__/candles';
import { buildChartData } from './chart-data.builder';
import { barsForPdFvgScan, brokerServerOffsetSec, evaluatePdFvgFibVpLive, scanPdFvgFibVpSetups } from './pd-fvg-fib-vp.strategy';
import { mergeStrategyParams } from './strategy-catalog';
import { simulateStrategyTrades } from './strategy-trade-engine';

/** Integration: historical candle fixture through the existing backtest, chart and live entry points. */
describe('PDH_PDL_FVG_FIB (PDH/PDL Liquidity Sweep + FVG)', () => {
  // TP at PDH/PDL only and no break-even, so the fixture's TP exits stay the same.
  const params = mergeStrategyParams('PDH_PDL_FVG_FIB', { takeProfitR: 0, breakEvenAtR: 0, exitTarget: 1, tp1Fib: 0, fibAnchorPd: 1 });
  const { bars, daily } = bothSidesFixture();
  const afterAll = TUE + 92 * M15 + M15;

  it('returns filled BUY and SELL trades with engine exits', () => {
    const setups = scanPdFvgFibVpSetups(bars, params, 'XAUUSD', daily, { nowSec: afterAll });
    expect(setups.map((s) => [s.side, s.entryPrice, s.stopLoss, s.takeProfit, s.exit])).toEqual([
      ['BUY', 2015, 2012, 2050, 'TP'],
      ['SELL', 2042, 2046, 2000, 'TP'],
    ]);
  });

  it('15. backtest execution uses the limit fill and the engine exit (no re-simulation)', () => {
    const trades = simulateStrategyTrades({
      strategyId: 'PDH_PDL_FVG_FIB',
      symbol: 'XAUUSD',
      params,
      timeframe: 15,
      bars,
      d1Bars: daily,
    });
    expect(trades.map((t) => [t.side, t.entryTime, t.entryPrice, t.exitPrice, t.points])).toEqual([
      ['BUY', TUE + 5 * M15, 2015, 2050, 35],
      ['SELL', TUE + 10 * M15, 2042, 2000, 42],
    ]);
  });

  it('builds chart boxes (PD range, FVG zones), sweep labels and priced trade levels', () => {
    const chart = buildChartData({ strategyId: 'PDH_PDL_FVG_FIB', symbol: 'XAUUSD', timeframe: 15, bars, params, d1Bars: daily });
    expect(chart.boxes?.some((box) => box.id.startsWith('pd-range-') && box.top === 2050 && box.bottom === 2000)).toBe(true);
    expect(chart.boxes?.some((box) => box.id.startsWith('fvg-') && box.top === 2015 && box.bottom === 2012)).toBe(true);
    expect(chart.markers.some((m) => m.text === 'PDL Sweep 1995.00')).toBe(true);
    expect(chart.markers.some((m) => m.text === 'PDH Sweep 2051.00')).toBe(true);
    expect(chart.overlays.some((o) => o.title === 'Entry 2042.00')).toBe(true);
    expect(chart.pnl).toMatchObject({ totalTrades: 2, wins: 2, netPoints: 77 });
  });

  it('live evaluation reports a pending limit setup and ignores the forming candle', () => {
    const head = [
      [2025, 2028, 2022, 2024],
      [2010, 2012, 1995, 2005],
      [2006, 2014, 2004, 2013],
    ] as const;
    const closed = [...flatBars(MON, 92, 2025), ...day(TUE, head.map((r) => [...r] as [number, number, number, number]), 2013, 3)];
    // Forming candle would confirm a bullish FVG, but it has not closed yet.
    const forming = bar(TUE + 3 * M15, [2016, 2022, 2015, 2021]);
    const midForming = TUE + 3 * M15 + 300;
    const waiting = evaluatePdFvgFibVpLive({ symbol: 'XAUUSD', params, bars: [...closed, forming], d1Bars: [d1(MON, 2050, 2000)], nowSec: midForming });
    expect(waiting.signal).toBe('HOLD');
    const confirmed = evaluatePdFvgFibVpLive({ symbol: 'XAUUSD', params, bars: [...closed, forming], d1Bars: [d1(MON, 2050, 2000)], nowSec: TUE + 4 * M15 });
    expect(confirmed).toMatchObject({ signal: 'BUY', entryPrice: 2015, stopLoss: 2012, takeProfit: 2050 });
  });

  it('treats MetaRPC bar times as broker server time (timeUtc gives the offset), so recent candles count as closed', () => {
    const offset = 2 * 3600;
    const realNow = TUE + 10 * M15 + 60;
    // Server-time bars: the candle that opened at server TUE + 9×M15 + 2h closed 60 s ago in real time.
    const server = Array.from({ length: 10 }, (_, i) => {
      const time = TUE + i * M15 + offset;
      return { time, timeUtc: time - offset, open: 1, high: 2, low: 0.5, close: 1.5 };
    });
    expect(brokerServerOffsetSec(server)).toBe(offset);
    expect(barsForPdFvgScan(server, M15, realNow)).toHaveLength(10);
    expect(brokerServerOffsetSec(bars)).toBe(0);
  });
});
