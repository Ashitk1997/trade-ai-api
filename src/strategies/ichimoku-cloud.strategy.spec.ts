import { applyBacktestRunOptions, buildBacktestReport, resolveBacktestRunPreset } from './backtest-report';
import { buildChartData } from './chart-data.builder';
import { closedIchimokuBars, evaluateIchimokuLive } from './ichimoku-cloud.live';
import { ichimokuDay, ichimokuLines, resolveIchimokuSettings, scanIchimoku } from './ichimoku-cloud.strategy';
import { pointsToUsd } from './points-to-usd.util';
import { forexAlertStrategies } from '../forex-alerts/forex-alert-strategies';
import type { PriceBar } from './strategy.types';

const T0 = Date.parse('2026-01-05T00:00:00Z') / 1000;
const M15 = 900;

/** Candles through these closes; each opens at the previous close, with 0.5 of wick. */
const path = (closes: number[], scale = 1, base = 0): PriceBar[] => closes.map((close, i) => {
  const open = closes[i - 1] ?? close;
  const px = (value: number) => base + value * scale;
  return { time: T0 + i * M15, open: px(open), high: px(Math.max(open, close) + 0.5), low: px(Math.min(open, close) - 0.5), close: px(close) };
});
const steps = (from: number, count: number, step: number) => Array.from({ length: count }, (_, i) => from + (i + 1) * step);

/** Falls for 100 candles, then rises for 80 (a BUY), then falls back through all lines. */
const reversal = [...steps(300, 100, -1), ...steps(200, 80, 2), ...steps(360, 60, -2)];
const mirror = reversal.map((value) => 600 - value);

/** A straight V puts the cloud far from price, so the stop limit is off except where it is tested. */
const ANY_STOP = { maxStopAtr: 0 };

describe('Ichimoku Cloud', () => {
  it('draws the lines as TradingView does: midpoints, cloud 25 candles ahead', () => {
    const bars = path(reversal);
    const settings = resolveIchimokuSettings({});
    const lines = ichimokuLines(bars, settings);
    const mid = (from: number, to: number) => {
      const part = bars.slice(from, to + 1);
      return (Math.max(...part.map((b) => b.high)) + Math.min(...part.map((b) => b.low))) / 2;
    };
    const i = 150;
    expect(lines.conversion[i]).toBe(mid(i - 8, i));
    expect(lines.base[i]).toBe(mid(i - 25, i));
    expect(lines.cloudA[i]).toBe((mid(i - 33, i - 25) + mid(i - 50, i - 25)) / 2);
    expect(lines.cloudB[i]).toBe(mid(i - 76, i - 25));
    expect(lines.cloudB[75]).toBeNaN();
  });

  it('BUY: enters above the cloud, SL below it, closes 33% / 33% / the rest', () => {
    const bars = path(reversal);
    const { trades, lines } = scanIchimoku(bars, ANY_STOP);
    const trade = trades.find((row) => row.side === 'BUY')!;
    const at = bars.findIndex((bar) => bar.time === trade.time);
    expect(trade.entry).toBe(bars[at].close);
    expect(trade.entry).toBeGreaterThan(Math.max(lines.cloudA[at], lines.cloudB[at]));
    expect(trade.stopLoss).toBeLessThan(Math.min(lines.cloudA[at], lines.cloudB[at]));
    expect(trade.legs.map((leg) => [leg.reason, leg.share])).toEqual([['CONVERSION', 0.33], ['BASE', 0.33], ['CLOUD', 0.34]]);
    // Every part leaves on the first close beyond its own line.
    const line = { CONVERSION: lines.conversion, BASE: lines.base };
    for (const leg of trade.legs.slice(0, 2)) {
      const values = line[leg.reason as 'CONVERSION' | 'BASE'];
      const first = bars.findIndex((bar, i) => i > at && bar.close < values[i]);
      expect(leg).toMatchObject({ time: bars[first].time, price: bars[first].close });
    }
    const weighted = trade.legs.reduce((sum, leg) => sum + leg.share * (leg.price - trade.entry), 0);
    expect(trade.points).toBeCloseTo(weighted, 8);
    expect(trade.points).toBeGreaterThan(0);
  });

  it('SELL is the exact mirror', () => {
    const buys = scanIchimoku(path(reversal), ANY_STOP).trades;
    expect(buys.length).toBeGreaterThan(0);
    const sells = scanIchimoku(path(mirror), ANY_STOP).trades;
    expect(sells.map((t) => t.time)).toEqual(buys.map((t) => t.time));
    expect(sells.map((t) => t.side)).toEqual(buys.map((t) => (t.side === 'BUY' ? 'SELL' : 'BUY')));
    sells.forEach((sell, i) => expect(sell.points).toBeCloseTo(buys[i].points, 8));
  });

  it('the stop closes everything left, at the open when price gaps beyond it', () => {
    const { trades } = scanIchimoku(path(reversal), ANY_STOP);
    const buy = trades.find((row) => row.side === 'BUY')!;
    const bars = path(reversal);
    const at = bars.findIndex((bar) => bar.time === buy.time);
    const next = (open: number, low: number): PriceBar => ({ time: bars[at + 1].time, open, high: open + 0.1, low, close: low + 0.05 });
    const touched = scanIchimoku([...bars.slice(0, at + 1), next(buy.entry, buy.stopLoss - 1)], ANY_STOP).trades.at(-1)!;
    expect(touched).toMatchObject({ open: false, exitTime: bars[at + 1].time });
    expect(touched.legs.map((leg) => leg.reason)).toEqual(['STOP_LOSS', 'STOP_LOSS', 'STOP_LOSS']);
    expect(touched.points).toBeCloseTo(buy.stopLoss - buy.entry, 8);
    const gapped = scanIchimoku([...bars.slice(0, at + 1), next(buy.stopLoss - 5, buy.stopLoss - 6)], ANY_STOP).trades.at(-1)!;
    expect(gapped.points).toBeCloseTo(buy.stopLoss - 5 - buy.entry, 8);
  });

  it('does not trade a sideways market, and the filter is what stops it', () => {
    const sideways = path(Array.from({ length: 400 }, (_, i) => 100 + 2 * Math.sin(i / 6) + 1.5 * Math.sin(i * 1.7)));
    expect(scanIchimoku(sideways, { ...ANY_STOP, rangeFilter: 0 }).trades.length).toBeGreaterThan(20);
    expect(scanIchimoku(sideways, ANY_STOP).trades).toEqual([]);
    const flat = scanIchimoku(path(Array.from({ length: 300 }, (_, i) => 100 + (i % 2) * 0.2)));
    expect(flat.trades).toEqual([]);
  });

  it('waits until the lagging line is free of the candles around it and of the cloud', () => {
    for (const seed of [2, 9, 23, 41]) {
      let state = seed;
      const random = () => { state = (state * 48_271) % 2_147_483_647; return state / 2_147_483_647 - 0.5; };
      let drift = 0;
      let last = 500;
      const bars = path(Array.from({ length: 1_500 }, (_, i) => {
        if (i % 45 === 0) drift = random() * 1.6;
        return (last += drift + random() * 5);
      }));
      const free = (scan: ReturnType<typeof scanIchimoku>) => scan.trades.map((trade) => {
        const i = bars.findIndex((bar) => bar.time === trade.time);
        const around = bars.slice(i - 30, i - 19); // 25 back, 5 on each side
        const cloud = [scan.lines.cloudA[i - 25], scan.lines.cloudB[i - 25]];
        return trade.side === 'BUY'
          ? trade.entry > Math.max(...around.map((bar) => bar.high), ...cloud) : trade.entry < Math.min(...around.map((bar) => bar.low), ...cloud);
      });
      const strict = free(scanIchimoku(bars, ANY_STOP));
      expect(strict.length).toBeGreaterThan(3);
      expect(strict.every(Boolean)).toBe(true);
      expect(free(scanIchimoku(bars, { ...ANY_STOP, strictLagging: 0 })).every(Boolean)).toBe(false);
    }
  });

  it('skips a trade whose SL is too far away', () => {
    expect(scanIchimoku(path(reversal), {}).trades).toEqual([]);
    expect(scanIchimoku(path(reversal), { ...ANY_STOP, maxStopPoints: 0.1 }).trades).toEqual([]);
  });

  it('never looks ahead: the entries and closed parts do not change when later candles arrive', () => {
    const bars = path(reversal);
    const full = scanIchimoku(bars, ANY_STOP).trades;
    expect(full.length).toBeGreaterThan(0);
    for (let end = 80; end <= bars.length; end += 1) {
      const last = bars[end - 1].time;
      const known = full.filter((trade) => trade.time <= last)
        .map((t) => ({ time: t.time, entry: t.entry, stopLoss: t.stopLoss, legs: t.legs.filter((leg) => leg.time <= last) }));
      const seen = scanIchimoku(bars.slice(0, end), ANY_STOP).trades
        .map((t) => ({ time: t.time, entry: t.entry, stopLoss: t.stopLoss, legs: t.legs }));
      expect(seen).toEqual(known);
    }
  });

  it('live: signals once, when the entry candle has closed', () => {
    const bars = path(reversal);
    const buy = scanIchimoku(bars, ANY_STOP).trades.find((row) => row.side === 'BUY')!;
    const upTo = bars.filter((bar) => bar.time <= buy.time);
    const at = (nowSec: number, rows = upTo) => evaluateIchimokuLive({ symbol: 'XAUUSD', params: ANY_STOP, bars: rows, nowSec });
    expect(at(buy.time + M15)).toMatchObject({ signal: 'BUY', entryPrice: buy.entry, alertKey: `ICHIMOKU_CLOUD:${buy.time}:BUY` });
    expect(at(buy.time + M15 - 1).signal).toBe('HOLD');
    expect(at(buy.time + 2 * M15, bars.filter((bar) => bar.time <= buy.time + M15)).signal).toBe('HOLD');
    expect(closedIchimokuBars(upTo, buy.time + M15 - 1)).toHaveLength(upTo.length - 1);
  });

  it('reports small-priced pairs with full precision and their own lot size', () => {
    const bars = path(reversal, 0.0001, 1.05);
    const report = buildBacktestReport({
      preset: applyBacktestRunOptions(resolveBacktestRunPreset('ICHIMOKU_CLOUD'), { timeframe: 15 }),
      symbol: 'EURUSD', params: ANY_STOP, bars, fromDate: '2026-01-05', toDate: '2026-01-09',
      fromSec: T0, toSec: T0 + 5 * 86_400, lots: 0.1, usdInr: 1, rateSource: 'manual', spread: 0.0001, slippage: 0,
      exitMode: 'ALL', loadedAt: new Date().toISOString(),
    });
    const buy = scanIchimoku(bars, ANY_STOP).trades.find((row) => row.side === 'BUY')!;
    const row = report.trades.find((trade) => trade.side === 'BUY')!;
    expect(row.exit).toBe('LINE_EXIT');
    expect(row.netPoints).toBeCloseTo(buy.points - 0.0001, 4);
    expect(row.pnlUsd).toBeCloseTo(row.netPoints * 10_000, 1);
    expect(report.summary.netPoints).not.toBe(0);
    expect(report.exitResults).toBeUndefined();
  });

  it('converts points to USD per market', () => {
    expect(pointsToUsd('XAUUSD.m', 2, 0.01, 2600)).toBeCloseTo(2);
    expect(pointsToUsd('EURUSD', 0.001, 0.1, 1.1)).toBeCloseTo(10);
    expect(pointsToUsd('USDJPY', 0.15, 1, 150)).toBeCloseTo(100);
    expect(pointsToUsd('BTCUSD', 500, 0.01, 90_000)).toBeCloseTo(5);
    expect(pointsToUsd('EURGBP', 0.001, 1, 0.85)).toBeUndefined();
  });

  it('chart: all five lines, the cloud drawn ahead of the last candle, and the part exits', () => {
    const bars = path(reversal);
    const chart = buildChartData({ strategyId: 'ICHIMOKU_CLOUD', symbol: 'XAUUSD', timeframe: 15, bars, params: ANY_STOP });
    expect(chart.overlays.map((row) => row.id)).toEqual(expect.arrayContaining(['ichi-conversion', 'ichi-base', 'ichi-a', 'ichi-b', 'ichi-lagging']));
    const cloud = chart.overlays.find((row) => row.id === 'ichi-a')!.points;
    expect(cloud.at(-1)!.time).toBe(bars.at(-1)!.time + 25 * M15);
    expect(cloud.every((point, i) => i === 0 || point.time > cloud[i - 1].time)).toBe(true);
    expect(chart.markers.some((marker) => marker.text === 'Conv')).toBe(true);
  });

  it('takes only the chosen side, and no more trades a day than allowed', () => {
    const bars = path(reversal);
    const sides = (params: Record<string, number>) => scanIchimoku(bars, { ...ANY_STOP, ...params }).trades.map((trade) => trade.side);
    const both = sides({});
    expect(both).toEqual(expect.arrayContaining(['BUY', 'SELL']));
    expect(new Set(sides({ tradeSide: 1 }))).toEqual(new Set(['BUY']));
    expect(new Set(sides({ tradeSide: 2 }))).toEqual(new Set(['SELL']));
    const days = scanIchimoku(bars, { ...ANY_STOP, maxTradesPerDay: 1 }).trades.map((trade) => ichimokuDay(trade.time));
    expect(days.length).toBeGreaterThan(0);
    expect(new Set(days).size).toBe(days.length);
  });

  it('sends no alerts yet', () => {
    expect(forexAlertStrategies().some((row) => row.id === 'ICHIMOKU_CLOUD')).toBe(false);
  });
});
