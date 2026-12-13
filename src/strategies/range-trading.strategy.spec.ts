import {
  evaluateRangeTradingLive,
  resolveRangeTradingParams,
  scanRangeTradingSetups,
  simulateRangeTradingTrades,
} from './range-trading.strategy';
import { PriceBar } from './strategy.types';

function bar(time: number, o: number, h: number, l: number, c: number): PriceBar {
  return { time, open: o, high: h, low: l, close: c };
}

function buildOscillatingBars(count: number, base = 2650): PriceBar[] {
  const out: PriceBar[] = [];
  const start = 1_700_000_000;
  const step = 300;
  const support = base;
  const resistance = base + 8;
  for (let i = 0; i < count; i += 1) {
    const t = start + i * step;
    const phase = i % 8;
    if (phase < 2) {
      out.push(bar(t, support + 5, support + 5.5, support - 0.2, support + 0.4));
    } else if (phase < 4) {
      out.push(bar(t, resistance - 5, resistance + 0.2, resistance - 5, resistance - 0.4));
    } else if (phase === 4) {
      out.push(bar(t, support + 1, support + 2, support - 0.6, support + 1.2));
    } else if (phase === 5) {
      out.push(bar(t, resistance - 1, resistance + 0.6, resistance - 0.8, resistance - 1.1));
    } else {
      out.push(bar(t, base + 4, base + 5, base + 3, base + 4.2));
    }
  }
  return out;
}

describe('range-trading.strategy', () => {
  const params = resolveRangeTradingParams({
    rangeLookback: 40,
    atrPeriod: 14,
    rangeMinAtr: 1.5,
    rangeMaxAtr: 12,
    maxSpreadPoints: 2,
  });

  it('resolves production defaults for XAUUSD M5', () => {
    const p = resolveRangeTradingParams({});
    expect(p.rangeLookback).toBe(40);
    expect(p.minRewardMultiple).toBe(1.5);
    expect(p.maxTradesPerZone).toBe(3);
  });

  it('emits non-duplicate range setups', () => {
    const bars = buildOscillatingBars(120);
    const setups = scanRangeTradingSetups(bars, params, 'XAUUSD', 0.2);
    const ids = new Set(setups.map((s) => s.signalId));
    expect(ids.size).toBe(setups.length);
    setups.forEach((setup) => {
      expect(setup.rewardRisk).toBeGreaterThanOrEqual(1.5);
    });
  });

  it('simulates SL/TP without lookahead on entry bar', () => {
    const bars = buildOscillatingBars(100);
    const setups = scanRangeTradingSetups(bars, params, 'XAUUSD', 0.2).slice(0, 3);
    const trades = simulateRangeTradingTrades(bars, setups);
    trades.forEach((trade, index) => {
      expect(trade.entryTime).toBeGreaterThanOrEqual(setups[index].entryTime);
    });
  });

  it('evaluateRangeTradingLive respects spread validation', () => {
    const bars = buildOscillatingBars(100);
    const tight = evaluateRangeTradingLive({
      symbol: 'XAUUSD',
      params,
      bars,
      bid: 2650,
      ask: 2650.2,
    });
    const wide = evaluateRangeTradingLive({
      symbol: 'XAUUSD',
      params: { ...params, maxSpreadPoints: 0.5 },
      bars,
      bid: 2650,
      ask: 2652,
    });
    expect(wide.signal).toBe('HOLD');
    expect(wide.note).toMatch(/Spread/i);
    expect(['BUY', 'SELL', 'HOLD']).toContain(tight.signal);
  });
});
