import { buildChartData } from './chart-data.builder';
import { PriceBar } from './strategy.types';
import {
  ema200SplitTargets,
  emaCrossoverEntryPrice,
  evaluateEma200Live,
  freshEma200Setup,
  scanEma200Crosses,
  emaLadderReportGrossPoints,
  simulateEma200Ladder,
} from './ema-200-cross.strategy';

function barsFrom(closes: number[], step: number): PriceBar[] {
  return closes.map((close, index) => ({
    time: 1_700_000_000 + index * step,
    open: close,
    high: close + 0.4,
    low: close - 0.4,
    close,
  }));
}

function declineThenRally(): number[] {
  const closes: number[] = [];
  for (let i = 0; i < 220; i += 1) closes.push(180 - i * 0.35);
  const floor = closes[closes.length - 1];
  for (let i = 1; i <= 25; i += 1) closes.push(floor + i * 0.9);
  return closes;
}

function rallyThenDrop(): number[] {
  const closes: number[] = [];
  for (let i = 0; i < 220; i += 1) closes.push(80 + i * 0.35);
  const top = closes[closes.length - 1];
  for (let i = 1; i <= 25; i += 1) closes.push(top - i * 0.9);
  return closes;
}

describe('EMA 20/50 cross to EMA 200', () => {
  it('splits entry to EMA 200 into three equal take-profit steps', () => {
    const sell = ema200SplitTargets('XAUUSD', 'SELL', 4100, 4000);
    expect(sell.tp3).toBe(4000);
    expect(sell.tp1).toBeCloseTo(4066.67, 1);
    expect(sell.tp2).toBeCloseTo(4033.33, 1);
    const buy = ema200SplitTargets('XAUUSD', 'BUY', 4000, 4100);
    expect(buy.tp3).toBe(4100);
    expect(buy.tp1).toBeCloseTo(4033.33, 1);
  });

  it('buys when EMA 20 crosses above EMA 50 and targets EMA 200 with a 10 point stop', () => {
    const bars = barsFrom(declineThenRally(), 300);
    const setups = scanEma200Crosses(bars, { fastPeriod: 20, slowPeriod: 50, emaTargetPeriod: 200, stopLossPoints: 10 }, 'XAUUSD', 'M5');
    const buy = setups.find((setup) => setup.side === 'BUY');
    expect(buy).toBeDefined();
    expect(buy!.stopLoss).toBeCloseTo(buy!.entryPrice - 10, 2);
    expect(buy!.takeProfit).toBeGreaterThan(buy!.entryPrice);
  });

  it('sells when EMA 20 crosses below EMA 50 and targets EMA 200 with a 10 point stop', () => {
    const bars = barsFrom(rallyThenDrop(), 900);
    const setups = scanEma200Crosses(bars, { stopLossPoints: 10 }, 'XAUUSD', 'M15');
    const sell = setups.find((setup) => setup.side === 'SELL');
    expect(sell).toBeDefined();
    expect(sell!.stopLoss).toBeCloseTo(sell!.entryPrice + 10, 2);
    expect(sell!.takeProfit).toBeLessThan(sell!.entryPrice);
  });

  it('signals only when the latest closed candle is the cross', () => {
    const bars = barsFrom(declineThenRally(), 300);
    const setups = scanEma200Crosses(bars, { stopLossPoints: 10 }, 'XAUUSD', 'M5');
    const buy = setups.find((setup) => setup.side === 'BUY');
    expect(buy).toBeDefined();
    const cut = bars.filter((bar) => bar.time <= buy!.time);
    const now = buy!.time + 300;
    const fresh = freshEma200Setup(cut, { stopLossPoints: 10 }, 'XAUUSD', 'M5', 300, now);
    expect(fresh?.side).toBe('BUY');
    expect(fresh?.time).toBe(buy!.time);
    const later = freshEma200Setup(bars, { stopLossPoints: 10 }, 'XAUUSD', 'M5', 300, bars.at(-1)!.time + 300);
    expect(later?.time).not.toBe(buy!.time);
    const params = { fastPeriod: 20, slowPeriod: 50, emaTargetPeriod: 200, stopLossPoints: 10 };
    const live = evaluateEma200Live({
      symbol: 'XAUUSD',
      params,
      m5: cut,
      m15: cut,
      bid: buy!.entryPrice + 50,
      ask: buy!.entryPrice + 51,
      nowSec: now,
    });
    expect(live.signal).toBe('BUY');
    expect(live.entryPrice).toBe(buy!.entryPrice);
    expect(live.entryPrice).not.toBeCloseTo(buy!.entryPrice + 51, 2);
  });

  it('interpolates the EMA 20/50 cross level instead of using the candle close', () => {
    const bar: PriceBar = { time: 1, open: 4055, low: 4052, high: 4065, close: 4062.48 };
    const entry = emaCrossoverEntryPrice(bar, 4050, 4056, 4054, 4055.5, 'XAUUSD');
    expect(entry).toBeLessThan(bar.close);
    expect(entry).toBeGreaterThanOrEqual(bar.low);
    const bars = barsFrom(declineThenRally(), 300);
    const buy = scanEma200Crosses(
      bars,
      { fastPeriod: 20, slowPeriod: 50, emaTargetPeriod: 200, stopLossPoints: 10 },
      'XAUUSD',
      'M5',
    ).find((setup) => setup.side === 'BUY');
    expect(buy).toBeDefined();
    const signal = bars.find((row) => row.time === buy!.time);
    expect(signal).toBeDefined();
    expect(buy!.entryPrice).not.toBeCloseTo(signal!.close, 2);
  });

  it('records TP1 touch before a stop-out on the ladder path', () => {
    const entry = 4100;
    const bars: PriceBar[] = [
      { time: 100, open: entry, high: entry + 2, low: entry - 2, close: entry },
      { time: 200, open: entry, high: entry + 2, low: 4055, close: 4060 },
      { time: 300, open: 4060, high: 4115, low: 4058, close: 4110 },
    ];
    const setup = {
      time: 100,
      side: 'SELL' as const,
      entryPrice: entry,
      stopLoss: 4110,
      takeProfit1: 4066.67,
      takeProfit2: 4033.33,
      takeProfit3: 4000,
    };
    const outcome = simulateEma200Ladder(setup, bars);
    expect(outcome.tp1Hit).toBe(true);
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.exitPrice).toBeCloseTo(4077.5, 1);
    expect(setup.entryPrice - outcome.exitPrice).toBeGreaterThan(0);
  });

  it('exits in profit after TP1 and TP2 when trailed stop is hit', () => {
    const entry = 4100;
    const bars: PriceBar[] = [
      { time: 100, open: entry, high: entry + 2, low: entry - 2, close: entry },
      { time: 200, open: entry, high: entry + 2, low: 4030, close: 4040 },
      { time: 300, open: 4040, high: 4120, low: 4038, close: 4110 },
    ];
    const setup = {
      time: 100,
      side: 'SELL' as const,
      entryPrice: entry,
      stopLoss: 4110,
      takeProfit1: 4066.67,
      takeProfit2: 4033.33,
      takeProfit3: 4000,
    };
    const outcome = simulateEma200Ladder(setup, bars);
    expect(outcome.tp1Hit).toBe(true);
    expect(outcome.tp2Hit).toBe(true);
    expect(outcome.exit).toBe('STOP_LOSS');
    const points = emaLadderReportGrossPoints(setup, outcome);
    expect(points).toBeCloseTo(setup.entryPrice - outcome.exitPrice, 1);
    expect(points).toBeGreaterThan(0);
  });

  it('reports a stop as loss only when no target was touched', () => {
    const entry = 4100;
    const setup = {
      time: 100,
      side: 'SELL' as const,
      entryPrice: entry,
      stopLoss: 4110,
      takeProfit1: 4066.67,
      takeProfit2: 4033.33,
      takeProfit3: 4000,
    };
    const outcome = {
      exit: 'STOP_LOSS' as const,
      exitPrice: 4110,
      tp1Hit: false,
      tp2Hit: false,
      tp3Hit: false,
    };
    expect(emaLadderReportGrossPoints(setup, outcome)).toBeCloseTo(-10, 2);
  });

  it('allows a second cross only after the first trade has stopped out or hit target', () => {
    const bars = barsFrom(rallyThenDrop(), 900);
    const setups = scanEma200Crosses(bars, { stopLossPoints: 10 }, 'XAUUSD', 'M15');
    for (let i = 1; i < setups.length; i += 1) {
      expect(setups[i].time).toBeGreaterThan(setups[i - 1].time);
    }
  });

  it('does not let warmup-only positions block crosses inside the backtest window', () => {
    const bars = barsFrom(declineThenRally(), 300);
    const reportStart = bars[Math.floor(bars.length * 0.45)].time;
    const full = scanEma200Crosses(bars, { stopLossPoints: 10 }, 'XAUUSD', 'M5');
    const scoped = scanEma200Crosses(bars, { stopLossPoints: 10 }, 'XAUUSD', 'M5', reportStart);
    const inWindow = full.filter((setup) => setup.time >= reportStart);
    expect(scoped.map((setup) => setup.time)).toEqual(inWindow.map((setup) => setup.time));
  });

  it('draws every backtest trade on the chart', () => {
    const bars = barsFrom(declineThenRally(), 300);
    const chart = buildChartData({
      strategyId: 'EMA_200_CROSS',
      symbol: 'XAUUSD',
      timeframe: 5,
      bars,
      params: { fastPeriod: 20, slowPeriod: 50, emaTargetPeriod: 200, stopLossPoints: 10 },
    });
    expect(chart.tradeSetups.length).toBeGreaterThan(0);
    expect(chart.pnl.totalTrades).toBeGreaterThan(0);
    expect(chart.markers.filter((marker) => marker.text === 'Buy' || marker.text === 'Sell')).toHaveLength(chart.tradeSetups.length);
    expect(chart.overlays.filter((overlay) => overlay.id.endsWith('-sl'))).toHaveLength(chart.tradeSetups.length);
  });
});
