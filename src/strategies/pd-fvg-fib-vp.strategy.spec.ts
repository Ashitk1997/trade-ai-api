import {
  barsForPdFvgScan,
  fibTargets,
  pdFvgLimitOrderFilled,
  resolvePdFvgFibVpParams,
  scanPdFvgFibVpSetups,
  targetAchievableByVolumeProfile,
} from './pd-fvg-fib-vp.strategy';
import type { PriceBar } from './strategy.types';

function fibTargetsFromRange(pdl: number, pdh: number, ratios: number[]) {
  const move = pdh - pdl;
  return ratios.map((r) => pdl + move * r);
}

describe('pd-fvg-fib-vp.strategy', () => {
  it('filters targets with volume profile achievability', () => {
    const profile = {
      poc: 100,
      val: 95,
      vah: 105,
      bins: [
        { low: 98, high: 99, weight: 2 },
        { low: 99, high: 100, weight: 10 },
        { low: 100, high: 101, weight: 8 },
        { low: 101, high: 102, weight: 1 },
      ],
    };
    expect(targetAchievableByVolumeProfile('SELL', 101, 96, profile)).toBe(true);
    expect(targetAchievableByVolumeProfile('BUY', 99, 106, profile)).toBe(true);
  });

  it('uses fixed Fib TP ladder for SELL near PDH (TV 0=PDL, 1=PDH)', () => {
    const params = resolvePdFvgFibVpParams({});
    const pdl = 3717;
    const pdh = 3818;
    const levels = fibTargets('XAUUSD', 'SELL', 3818, pdl, pdh, params);
    expect(levels).not.toBeNull();
    expect(Math.round(levels!.takeProfit1)).toBe(3796);
    expect(Math.round(levels!.takeProfit2)).toBe(3779);
    expect(Math.round(levels!.takeProfit3)).toBe(3768);
    expect(fibTargets('XAUUSD', 'SELL', 3790, pdl, pdh, params)).toBeNull();
  });

  it('matches TradingView fib TP math (PDL 3717, PDH 3818)', () => {
    const pdl = 3717;
    const pdh = 3818;
    const move = pdh - pdl;
    const [sell1, sell2, sell3] = fibTargetsFromRange(pdl, pdh, [0.786, 0.618, 0.5]);
    expect(Math.round(sell1)).toBe(3796);
    expect(Math.round(sell2)).toBe(3779);
    expect(Math.round(sell3)).toBe(3768);
    const [buy1, buy2, buy3] = fibTargetsFromRange(pdl, pdh, [0.382, 0.618, 0.786]);
    expect(Math.round(buy1)).toBe(3756);
    expect(Math.round(buy2)).toBe(3779);
    expect(Math.round(buy3)).toBe(3796);
    expect(pdl + move * 0).toBe(3717);
    expect(pdl + move * 1).toBe(3818);
  });

  it('treats limit fills on the entry bar wick', () => {
    expect(pdFvgLimitOrderFilled({ time: 1, open: 100, high: 102, low: 99, close: 101 }, 'SELL', 101)).toBe(true);
    expect(pdFvgLimitOrderFilled({ time: 1, open: 100, high: 100.5, low: 99, close: 100 }, 'SELL', 101)).toBe(false);
    expect(pdFvgLimitOrderFilled({ time: 1, open: 100, high: 101, low: 98.5, close: 99 }, 'BUY', 99)).toBe(true);
  });

  it('includes the forming M15 bar for same-session entries', () => {
    const period = 900;
    const base = 1_700_000_000;
    const raw = [0, 1, 2, 3].map((i) => ({
      time: base + i * period,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
    }));
    const now = base + 3 * period + 120;
    const scanBars = barsForPdFvgScan(raw, period, now);
    expect(scanBars.map((bar) => bar.time)).toEqual([base, base + period, base + 2 * period, base + 3 * period]);
  });

  it('returns setups without throwing on minimal history', () => {
    const bars: PriceBar[] = Array.from({ length: 90 }, (_, i) => ({
      time: 1_700_000_000 + i * 900,
      open: 2400 + (i % 5) * 0.1,
      high: 2401 + (i % 5) * 0.1,
      low: 2399 + (i % 5) * 0.1,
      close: 2400 + ((i + 1) % 5) * 0.1,
    }));
    expect(() => scanPdFvgFibVpSetups(bars, { stopLossPoints: 10 }, 'XAUUSD')).not.toThrow();
  });
});