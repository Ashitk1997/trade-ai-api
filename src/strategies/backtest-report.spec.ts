import { PriceBar } from './strategy.types';
import {
  BACKTEST_PRESETS,
  backtestPriceHistoryQuery,
  buildBacktestReport,
  EMA_200_BACKTEST_HISTORY_BARS,
  scoreBacktestTradesWithChallengePlan,
  simulateTradesFromSetups,
  tradeOnSelectedDays,
} from './backtest-report';

function barsFrom(closes: number[]): PriceBar[] {
  return closes.map((close, index) => ({
    time: 1_700_000_000 + index * 300,
    open: close,
    high: close + 0.4,
    low: close - 0.4,
    close,
  }));
}

describe('strategy backtest report', () => {
  it('uses protected partial-close P/L in the quick backtest instead of the normal trailing exit', () => {
    const setup = {
      time: 1, side: 'BUY' as const, entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      timeframe: 'H4', bars: [
        { time: 2, open: 100, low: 99, high: 110, close: 104 },
        { time: 3, open: 104, low: 89, high: 105, close: 90 },
      ],
    };
    const trades = simulateTradesFromSetups('GOLD_SCALP', [setup], 'LADDER', {}, {
      lots: 0.02,
      settings: {
        mode: 'AUTO', minRiskPct: 50, minPeakPoints: 0, retracePct: 50, bookPct: 50,
        fullCloseRetracePct: 0, reEntryEnabled: false, reEntrySlPoints: 5,
        reEntryUseLastBookVolume: true, maxCycles: 0,
      },
    });
    expect(trades).toHaveLength(1);
    expect(trades[0].points).toBeCloseTo(-2.5);
  });

  it('includes protection settings and protected results in the full report', () => {
    const closes = Array.from({ length: 220 }, (_, index) => 180 - index * 0.35);
    const floor = closes[closes.length - 1];
    for (let i = 1; i <= 40; i += 1) closes.push(floor + i * 1.2);
    const bars = barsFrom(closes);
    const protection = {
      mode: 'AUTO' as const, minRiskPct: 50, minPeakPoints: 0, retracePct: 50, bookPct: 50,
      fullCloseRetracePct: 0, reEntryEnabled: false, reEntrySlPoints: 5,
      reEntryUseLastBookVolume: true, maxCycles: 0,
    };
    const report = buildBacktestReport({
      preset: BACKTEST_PRESETS[0], symbol: 'XAUUSD',
      params: { fastPeriod: 20, slowPeriod: 50, emaTargetPeriod: 200, stopLossPoints: 10 },
      bars, fromDate: '2023-11-01', toDate: '2024-01-01',
      fromSec: bars[0].time, toSec: bars[bars.length - 1].time + 300,
      lots: 0.02, usdInr: 1, rateSource: 'manual', spread: 0, slippage: 0,
      exitMode: 'ALL', loadedAt: '2026-11-06T16:00:00.000Z',
      profitProtection: protection,
    });
    expect(report.profitProtection).toEqual(protection);
    expect(report.trades.length).toBeGreaterThan(0);
    const closed = report.trades.filter((trade) => trade.exit !== 'OPEN');
    expect(closed.length).toBeGreaterThan(0);
    expect(report.summary.pnlUsd).toBeCloseTo(closed.reduce((total, trade) => total + trade.pnlUsd, 0), 2);
    expect(report.historyNote).toContain('adverse wick first');
  });
  it('prices each closed trade as points times lots, after spread and slippage', () => {
    const closes: number[] = [];
    for (let i = 0; i < 220; i += 1) closes.push(180 - i * 0.35);
    const floor = closes[closes.length - 1];
    for (let i = 1; i <= 40; i += 1) closes.push(floor + i * 1.2);
    const bars = barsFrom(closes);
    const preset = BACKTEST_PRESETS[0];
    const report = buildBacktestReport({
      preset,
      symbol: 'XAUUSD',
      params: { fastPeriod: 20, slowPeriod: 50, emaTargetPeriod: 200, stopLossPoints: 10 },
      bars,
      fromDate: '2023-11-01',
      toDate: '2024-01-01',
      fromSec: bars[0].time,
      toSec: bars[bars.length - 1].time,
      lots: 0.01,
      usdInr: 94,
      rateSource: 'manual',
      spread: 0.3,
      slippage: 0.1,
      exitMode: 'TP1',
      loadedAt: '2026-11-06T16:00:00.000Z',
    });

    expect(report.trades.length).toBeGreaterThan(0);
    const trade = report.trades[0];
    expect(Math.abs(trade.entry - trade.stopLoss)).toBeCloseTo(10, 2);
    expect(Math.abs(trade.tp3 - trade.entry)).toBeGreaterThan(10);
    expect(Math.abs(trade.tp1 - trade.entry)).toBeGreaterThan(2);
    expect(trade.targets).toEqual([
      expect.objectContaining({ label: 'TP1', price: trade.tp1 }),
      expect.objectContaining({ label: 'TP2', price: trade.tp2 }),
      expect.objectContaining({ label: 'TP3', price: trade.tp3 }),
    ]);
    expect(report.summary.targetLabels).toEqual(['TP1', 'TP2', 'TP3']);
    expect(trade.tp1).not.toBe(trade.tp3);
    expect(trade.tp2).toBeGreaterThan(trade.tp1);
    expect(trade.tp3).toBeGreaterThan(trade.tp2);
    if (trade.exit === 'TARGET_1') expect(trade.exitPrice).toBe(trade.tp1);
    expect(trade.netPoints).toBeCloseTo(trade.grossPoints - 0.4, 2);
    expect(trade.pnlUsd).toBeCloseTo(trade.netPoints * 0.01 * 100, 2);
    expect(trade.pnlInr).toBeCloseTo(trade.pnlUsd * 94, 2);
    expect(report.summary.signals).toBe(report.trades.filter((row) => row.exit !== 'OPEN').length);
  });

  it('loads at least 1500 bars of history before the report end for EMA 200', () => {
    const fromSec = Math.floor(new Date('2026-11-05T00:00:00+05:30').getTime() / 1000);
    const toSec = Math.floor(new Date('2026-11-06T23:59:59+05:30').getTime() / 1000);
    const query = backtestPriceHistoryQuery(fromSec, toSec, 15, 600, EMA_200_BACKTEST_HISTORY_BARS);
    expect(query.maxBars).toBeGreaterThanOrEqual(EMA_200_BACKTEST_HISTORY_BARS);
    const period = 15 * 60;
    expect(toSec - query.fromTime).toBeGreaterThanOrEqual(EMA_200_BACKTEST_HISTORY_BARS * period - period);
  });

  it('applies $100 challenge plan filters (100-pip SL, plan lots, no 2/day cap)', () => {
    const entry = 2650;
    const t = Math.floor(new Date('2026-10-01T10:00:00+05:30').getTime() / 1000);
    const bars: PriceBar[] = [];
    for (let i = 0; i < 40; i += 1) {
      bars.push({ time: t + i * 900, open: entry, high: entry + 5, low: entry - 1.5, close: entry + 2 });
    }
    const baseSetup = {
      timeframe: 'M15',
      side: 'BUY' as const,
      entry,
      stopLoss: entry - 10,
      tp1: entry + 15,
      tp2: entry + 20,
      tp3: entry + 30,
      bars,
    };
    const setups = [0, 1, 2].map((offset) => ({
      ...baseSetup,
      time: t + offset * 120,
    }));
    const scored = scoreBacktestTradesWithChallengePlan(
      setups,
      'TP2',
      { symbol: 'XAUUSD', lots: 0.01, usdInr: 94, spread: 0.3, slippage: 0.1, params: {} },
      ['TP1', 'TP2', 'TP3'],
      false,
      '2026-10-01',
    );
    expect(scored.trades.length).toBe(3);
    expect(scored.challengePlan.tradesTaken).toBe(3);
    // Compulsory challenge SL: 100 pips = 10.00 price on XAUUSD (1 pip = 0.1).
    expect(scored.challengePlan.stopLossPips).toBe(100);
    expect(scored.challengePlan.dailyBreakdown.length).toBeGreaterThan(0);
    expect(scored.challengePlan.netPlanPnlUsd).toBeDefined();
    expect(Math.abs(scored.trades[0]!.entry - scored.trades[0]!.stopLoss)).toBeCloseTo(10, 2);
    expect(scored.trades[0]!.challengeLots).toBe(0.01);
  });

  it('keeps Monday through Wednesday in IST and drops the other weekdays', () => {
    const monday = Math.floor(Date.UTC(2026, 10, 2, 4, 30, 0) / 1000);
    const thursday = Math.floor(Date.UTC(2026, 10, 5, 4, 30, 0) / 1000);
    expect(tradeOnSelectedDays(monday, 'MON_WED')).toBe(true);
    expect(tradeOnSelectedDays(thursday, 'MON_WED')).toBe(false);
    expect(tradeOnSelectedDays(thursday, 'ALL')).toBe(true);
  });

  it('excludes Saturday and Sunday entries in IST when Days = ALL', () => {
    const saturday = Math.floor(new Date('2024-01-06T12:00:00+05:30').getTime() / 1000);
    const sunday = Math.floor(new Date('2024-01-07T12:00:00+05:30').getTime() / 1000);
    expect(tradeOnSelectedDays(saturday, 'ALL')).toBe(false);
    expect(tradeOnSelectedDays(sunday, 'ALL')).toBe(false);
  });

  it('keeps a single ladder report for EMA 200 even when ALL is requested', () => {
    const closes: number[] = [];
    for (let i = 0; i < 220; i += 1) closes.push(180 - i * 0.35);
    const floor = closes[closes.length - 1];
    for (let i = 1; i <= 40; i += 1) closes.push(floor + i * 1.2);
    const bars = barsFrom(closes);
    const preset = BACKTEST_PRESETS[0];
    const report = buildBacktestReport({
      preset,
      symbol: 'XAUUSD',
      params: { fastPeriod: 20, slowPeriod: 50, emaTargetPeriod: 200, stopLossPoints: 10 },
      bars,
      fromDate: '2023-11-01',
      toDate: '2024-01-01',
      fromSec: bars[0].time,
      toSec: bars[bars.length - 1].time,
      lots: 0.01,
      usdInr: 1,
      rateSource: 'manual',
      spread: 0,
      slippage: 0,
      exitMode: 'ALL',
      loadedAt: '2026-11-08T04:30:00.000Z',
    });
    expect(report.exitMode).toBe('LADDER');
    expect(report.exitResults?.map((row) => row.exitMode)).toEqual(['TP1', 'TP2', 'TP3', 'ALL']);
  });

  it('keeps a single ladder report for ALL on non-EMA strategies', () => {
    const preset = BACKTEST_PRESETS.find((item) => item.id === 'RSI_M5');
    expect(preset).toBeDefined();
    const bars = barsFrom(Array.from({ length: 40 }, () => 2400));
    const report = buildBacktestReport({
      preset: preset!,
      symbol: 'XAUUSD',
      params: { rsiPeriod: 14, stopLossPoints: 10, takeProfitPoints: 15, takeProfit2Points: 20, takeProfit3Points: 30 },
      bars,
      fromDate: '2023-11-01',
      toDate: '2024-01-01',
      fromSec: bars[0].time,
      toSec: bars[bars.length - 1].time,
      lots: 0.01,
      usdInr: 1,
      rateSource: 'manual',
      spread: 0,
      slippage: 0,
      exitMode: 'ALL',
      loadedAt: '2026-11-08T04:30:00.000Z',
    });
    expect(report.exitMode).toBe('LADDER');
    expect(report.exitResults?.map((row) => row.exitMode)).toEqual(['TP1', 'TP2', 'TP3', 'ALL']);
    expect(report.trades.length).toBeGreaterThanOrEqual(0);
  });
});
