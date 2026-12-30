import { istCalendarDate } from './strategy-ist-calendar.util';
import { evaluateGoldScalpingLive, scanGoldScalpingSetups } from './gold-scalping.strategy';
import { SMC_PERIOD_SEC } from './smc/smc.types';
import { PriceBar } from './strategy.types';

function buildH4H1Day(dayStartSec: number): { h4: PriceBar[]; h1: PriceBar[] } {
  const h4: PriceBar[] = [];
  const h1: PriceBar[] = [];
  for (let b = 0; b < 6; b += 1) {
    const t = dayStartSec + b * SMC_PERIOD_SEC.H4;
    const red = b % 2 === 0;
    if (red) {
      h4.push({ time: t, open: 2660, high: 2665, low: 2640, close: 2642 });
    } else {
      h4.push({ time: t, open: 2640, high: 2665, low: 2638, close: 2662 });
    }
    for (let h = 0; h < 4; h += 1) {
      const ht = t + h * SMC_PERIOD_SEC.H1;
      if (red) {
        h1.push({ time: ht, open: 2655 - h, high: 2656 - h, low: 2634, close: 2640 - h });
      } else {
        h1.push({ time: ht, open: 2640 + h, high: 2660 + h, low: 2637 + h, close: 2650 + h });
      }
    }
  }
  return { h4, h1 };
}

describe('gold scalping strategy', () => {
  it('sells after a red H4 close with entry on next open and TP at candle midpoint', () => {
    const signal: PriceBar = { time: 1_700_000_000, open: 2660, high: 2665, low: 2640, close: 2642 };
    const entryBar: PriceBar = { time: 1_700_014_400, open: 2643, high: 2655, low: 2638, close: 2650 };
    const h4 = [signal, entryBar];
    const h1: PriceBar[] = [];
    for (let i = 0; i < 4; i += 1) {
      const t = signal.time + i * 3600;
      h1.push({ time: t, open: 2655 - i, high: 2656 - i, low: 2634, close: 2640 - i });
    }
    const setups = scanGoldScalpingSetups(h4, h1, { slBufferPoints: 1 }, 'XAUUSD');
    expect(setups).toHaveLength(1);
    expect(setups[0].side).toBe('SELL');
    expect(setups[0].entryPrice).toBe(2643);
    expect(setups[0].takeProfit1).toBeLessThan(setups[0].entryPrice);
    expect(setups[0].stopLoss).toBeCloseTo(2643 + 10, 2);
  });

  it('caps stop loss at stopLossPoints when the H1 wick is wider', () => {
    const signal: PriceBar = { time: 1_700_000_000, open: 2660, high: 2665, low: 2640, close: 2642 };
    const entryBar: PriceBar = { time: 1_700_014_400, open: 2643, high: 2655, low: 2638, close: 2650 };
    const h4 = [signal, entryBar];
    const h1: PriceBar[] = [];
    for (let i = 0; i < 4; i += 1) {
      const t = signal.time + i * 3600;
      h1.push({ time: t, open: 2655 - i, high: 2656 - i, low: 2625, close: 2640 - i });
    }
    const setups = scanGoldScalpingSetups(h4, h1, { slBufferPoints: 1, stopLossPoints: 10 }, 'XAUUSD');
    expect(setups).toHaveLength(1);
    expect(setups[0].stopLoss).toBeCloseTo(2643 + 10, 2);
    expect(setups[0].reason).toContain('capped at 10 pt');
  });

  it('live signal during entry H4 matches backtest setup (not after entry H4 closes)', () => {
    const signal: PriceBar = { time: 1_700_000_000, open: 2660, high: 2665, low: 2640, close: 2642 };
    const entryTime = signal.time + SMC_PERIOD_SEC.H4;
    const entryBar: PriceBar = { time: entryTime, open: 2643, high: 2655, low: 2638, close: 2650 };
    const h1: PriceBar[] = [];
    for (let i = 0; i < 4; i += 1) {
      const t = signal.time + i * SMC_PERIOD_SEC.H1;
      h1.push({ time: t, open: 2655 - i, high: 2656 - i, low: 2634, close: 2640 - i });
    }
    jest.spyOn(Date, 'now').mockReturnValue((entryTime + 600) * 1000);
    const during = evaluateGoldScalpingLive({
      symbol: 'XAUUSD',
      params: { slBufferPoints: 1, stopLossPoints: 10 },
      goldScalpBars: { h4: [signal, entryBar], h1 },
      ask: 2644,
      bid: 2643,
    });
    expect(during.signal).toBe('SELL');
    expect(during.takeProfit1).toBeLessThan(during.entryPrice!);
    jest.spyOn(Date, 'now').mockReturnValue((entryTime + SMC_PERIOD_SEC.H4 + 60) * 1000);
    const after = evaluateGoldScalpingLive({
      symbol: 'XAUUSD',
      params: { slBufferPoints: 1, stopLossPoints: 10 },
      goldScalpBars: { h4: [signal, entryBar], h1 },
      ask: 2644,
      bid: 2643,
    });
    // The entry candle has closed green: that is the next setup, and it has no price yet (auto trade waits).
    expect(after).toMatchObject({ signal: 'BUY', alertKey: `GOLD_SCALP:${entryTime}`, entryPrice: 2643 });
    expect(after.setupAgeSec).toBeUndefined();
    jest.restoreAllMocks();
  });

  it('backtest-style scan: up to five setups per 6×H4 IST day (one per signal H4, no daily cap)', () => {
    const dayStart = 1_704_105_600; // fixed anchor
    const { h4, h1 } = buildH4H1Day(dayStart);
    const setups = scanGoldScalpingSetups(h4, h1, { slBufferPoints: 1, stopLossPoints: 10 }, 'XAUUSD');
    expect(setups.length).toBeGreaterThanOrEqual(2);
    const keys = new Set(setups.map((row) => row.signalTime));
    expect(keys.size).toBe(setups.length);
    const byDay = new Map<string, number>();
    for (const row of setups) {
      const day = istCalendarDate(row.entryTime);
      byDay.set(day, (byDay.get(day) ?? 0) + 1);
    }
    const maxPerDay = Math.max(...byDay.values());
    expect(maxPerDay).toBeLessThanOrEqual(6);
  });

  it('2× H4: skips single red without prior red', () => {
    const signal: PriceBar = { time: 1_700_000_000, open: 2660, high: 2665, low: 2640, close: 2642 };
    const entryBar: PriceBar = { time: 1_700_014_400, open: 2643, high: 2655, low: 2638, close: 2650 };
    const priorGreen: PriceBar = { time: 1_699_985_600, open: 2640, high: 2665, low: 2638, close: 2662 };
    const h4 = [priorGreen, signal, entryBar];
    const h1: PriceBar[] = [];
    for (let i = 0; i < 8; i += 1) {
      const t = priorGreen.time + i * 3600;
      h1.push({ time: t, open: 2655 - i, high: 2656 - i, low: 2634, close: 2640 - i });
    }
    const setups = scanGoldScalpingSetups(h4, h1, { requireConsecutiveH4: 1, slBufferPoints: 1 }, 'XAUUSD');
    expect(setups.some((s) => s.side === 'SELL' && s.signalTime === signal.time)).toBe(false);
  });

  it('2× H4: sells after two consecutive red closes', () => {
    const priorRed: PriceBar = { time: 1_699_985_600, open: 2660, high: 2662, low: 2638, close: 2640 };
    const signal: PriceBar = { time: 1_700_000_000, open: 2660, high: 2665, low: 2640, close: 2642 };
    const entryBar: PriceBar = { time: 1_700_014_400, open: 2643, high: 2655, low: 2638, close: 2650 };
    const h4 = [priorRed, signal, entryBar];
    const h1: PriceBar[] = [];
    for (let i = 0; i < 8; i += 1) {
      const t = priorRed.time + i * 3600;
      h1.push({ time: t, open: 2655 - i, high: 2653, low: 2634, close: 2640 - i });
    }
    const setups = scanGoldScalpingSetups(h4, h1, { requireConsecutiveH4: 1, slBufferPoints: 1 }, 'XAUUSD');
    const sell = setups.find((s) => s.signalTime === signal.time);
    expect(sell?.side).toBe('SELL');
    expect(sell?.reason).toContain('2×');
  });

  it('buys after a green H4 close', () => {
    const signal: PriceBar = { time: 1_700_000_000, open: 2640, high: 2665, low: 2638, close: 2662 };
    const entryBar: PriceBar = { time: 1_700_014_400, open: 2661, high: 2668, low: 2655, close: 2656 };
    const h4 = [signal, entryBar];
    const h1: PriceBar[] = [];
    for (let i = 0; i < 4; i += 1) {
      const t = signal.time + i * 3600;
      h1.push({ time: t, open: 2640 + i, high: 2660 + i, low: 2637 + i, close: 2650 + i });
    }
    const setups = scanGoldScalpingSetups(h4, h1, { slBufferPoints: 1 }, 'XAUUSD');
    expect(setups[0]?.side).toBe('BUY');
    expect(setups[0].stopLoss).toBeCloseTo(2661 - 10, 2);
  });
});
