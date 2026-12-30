import { forexAlertStrategies } from '../forex-alerts/forex-alert-strategies';
import { applyBacktestRunOptions, buildBacktestReport, resolveBacktestRunPreset } from './backtest-report';
import { buildChartData } from './chart-data.builder';
import { evaluateGoldEmaLive, GOLD_EMA_ID, GOLD_EMA_LIVE_BARS, goldEmaStopPoints, goldEmaStopProblem, scanGoldEma } from './gold-ema.strategy';
import type { PriceBar } from './strategy.types';

const T0 = Date.parse('2026-01-05T00:00:00Z') / 1000;
const M15 = 900;
const path = (closes: number[]): PriceBar[] => closes.map((close, i) => {
  const open = closes[i - 1] ?? close;
  return { time: T0 + i * M15, open, high: Math.max(open, close) + 0.5, low: Math.min(open, close) - 0.5, close };
});
const steps = (from: number, count: number, step: number) => Array.from({ length: count }, (_, i) => from + (i + 1) * step);
/** Falls through the warm-up, rises (BUY), then falls (exit and SELL). */
const bars = path([...steps(4000, 260, -0.5), ...steps(3870, 200, 1), ...steps(4070, 150, -1)]);
const [buy, sell] = scanGoldEma(bars).trades;
const at = bars.findIndex((bar) => bar.time === buy.time);

describe('Gold 40/75 EMA', () => {
  it('buys on the cross up, and the cross down closes it and opens the SELL on the same candle and price', () => {
    expect(scanGoldEma(bars).trades).toHaveLength(2);
    expect(buy).toMatchObject({ side: 'BUY', entry: bars[at].close, stopLoss: bars[at].close - 50, exitReason: 'CROSS', open: false });
    expect(buy.points).toBeCloseTo(buy.exitPrice - buy.entry, 6);
    expect(sell).toMatchObject({ side: 'SELL', time: buy.exitTime, entry: buy.exitPrice, stopLoss: buy.exitPrice + 50, open: true });
  });

  it('stops at the emergency SL, at the open after a gap, and then waits for the next cross', () => {
    const next = (open: number, low: number): PriceBar => ({ time: bars[at].time + M15, open, high: open + 0.1, low, close: open });
    const cut = bars.slice(0, at + 1);
    expect(scanGoldEma([...cut, next(buy.entry, buy.stopLoss - 1)]).trades).toMatchObject([{ exitReason: 'STOP_LOSS', exitPrice: buy.stopLoss }]);
    expect(scanGoldEma([...cut, next(buy.stopLoss - 5, buy.stopLoss - 6)]).trades.at(-1)).toMatchObject({ exitPrice: buy.stopLoss - 5 });
    const spike = bars.map((bar, i) => (i === at + 3 ? { ...bar, low: buy.stopLoss - 1 } : bar));
    expect(scanGoldEma(spike).trades.map((trade) => [trade.side, trade.time])).toEqual([['BUY', buy.time], ['SELL', sell.time]]);
  });

  it('takes the SL from its own setting only, within limits', () => {
    expect(goldEmaStopPoints({ stopLossPoints: 5 })).toBe(50);
    expect(goldEmaStopPoints({ emergencyStopPoints: 80 })).toBe(80);
    expect([0, 1, 501, Number.NaN].map((value) => goldEmaStopPoints({ emergencyStopPoints: value }))).toEqual([50, 50, 50, 50]);
    expect(goldEmaStopProblem(GOLD_EMA_ID, { emergencyStopPoints: 15 })).toBeUndefined();
    expect(goldEmaStopProblem(GOLD_EMA_ID, { emergencyStopPoints: 3 })).toMatch(/5 to 500/);
    expect(goldEmaStopProblem('GOLD_SCALP', { emergencyStopPoints: 3 })).toBeUndefined();
    expect(scanGoldEma(bars, { emergencyStopPoints: 15 }).trades[0].stopLoss).toBe(buy.entry - 15);
  });

  it('never changes its mind about a closed candle, and needs a full warm-up', () => {
    const full = scanGoldEma(bars).trades.map((trade) => trade.time);
    for (let end = at - 5; end <= bars.length; end += 7) {
      const last = bars[end - 1].time;
      expect(scanGoldEma(bars.slice(0, end)).trades.map((trade) => trade.time)).toEqual(full.filter((time) => time <= last));
    }
    expect(scanGoldEma(bars.slice(150, at + 1)).trades).toEqual([]);
    expect(GOLD_EMA_LIVE_BARS).toBeGreaterThan(600);
  });

  it('signals live on the entry candle only', () => {
    const rows = bars.slice(0, at + 1);
    expect(evaluateGoldEmaLive({ symbol: 'XAUUSD', params: {}, bars: rows, nowSec: buy.time + M15 })).toMatchObject({ signal: 'BUY', stopLoss: buy.stopLoss });
    expect(evaluateGoldEmaLive({ symbol: 'XAUUSD', params: {}, bars: bars.slice(0, at + 2), nowSec: buy.time + 2 * M15 }).signal).toBe('HOLD');
  });

  it('backtests with its own exits on any timeframe; a typed max SL does not change it', () => {
    const report = (maxStopLossPoints?: number) => buildBacktestReport({
      preset: applyBacktestRunOptions(resolveBacktestRunPreset(GOLD_EMA_ID), { timeframe: 15 }),
      symbol: 'XAUUSD', params: { emergencyStopPoints: 50 }, bars, fromDate: '2026-01-05', toDate: '2026-01-31',
      fromSec: T0, toSec: T0 + 26 * 86_400, lots: 0.01, usdInr: 90, rateSource: 'manual', spread: 0.3, slippage: 0,
      exitMode: 'ALL', loadedAt: '', ...(maxStopLossPoints ? { maxStopLossPoints } : {}),
    });
    const row = report().trades.at(-1)!;
    expect(row).toMatchObject({ side: 'BUY', exit: 'LINE_EXIT' });
    expect(row.netPoints).toBeCloseTo(buy.points - 0.3, 1);
    expect(report(10).trades).toEqual(report().trades);
    expect(resolveBacktestRunPreset(GOLD_EMA_ID).timeframe).toBe(15);
    expect(applyBacktestRunOptions(resolveBacktestRunPreset(GOLD_EMA_ID), { timeframe: 16385 }).timeframe).toBe(16385);
  });

  it('draws both averages and the exits, and has no alerts', () => {
    const chart = buildChartData({ strategyId: GOLD_EMA_ID, symbol: 'XAUUSD', timeframe: 15, bars, params: {} });
    expect(chart.overlays.map((row) => row.title)).toEqual(expect.arrayContaining(['EMA 40', 'EMA 75', 'Entry', 'SL']));
    expect(chart.markers.map((row) => row.text)).toEqual(expect.arrayContaining(['BUY', 'Exit', 'SELL']));
    expect(forexAlertStrategies().some((row) => row.id === GOLD_EMA_ID)).toBe(false);
  });
});
