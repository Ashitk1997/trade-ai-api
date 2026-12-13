import { SMC_PERIOD_SEC } from './smc/smc.types';
import {
  resolveMtfTrendFollowingParams,
  scanMtfTrendFollowingSetups,
  simulateMtfTrendLadder,
} from './mtf-trend-following.strategy';
import type { MtfTrendBarSet } from './mtf-trend-following.strategy';
import { PriceBar } from './strategy.types';

function bar(time: number, o: number, h: number, l: number, c: number): PriceBar {
  return { time, open: o, high: h, low: l, close: c };
}

function trendingBars(start: number, stepSec: number, count: number, base: number, drift: number): PriceBar[] {
  const out: PriceBar[] = [];
  for (let i = 0; i < count; i += 1) {
    const px = base + i * drift;
    out.push(bar(start + i * stepSec, px, px + 0.4, px - 0.15, px + 0.25));
  }
  return out;
}

describe('MTF Trend Following', () => {
  it('ignores zero SL/TP overrides from saved profiles', () => {
    const cfg = resolveMtfTrendFollowingParams({
      stopLossPoints: 0,
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
    });
    expect(cfg.stopLossPoints).toBe(1);
    expect(cfg.takeProfitPoints).toBe(1.5);
    expect(cfg.takeProfit2Points).toBe(3);
    expect(cfg.takeProfit3Points).toBe(4.5);
  });

  it('maps ladder exits: after TP1 the stop trails at 50% of the best move', () => {
    const entry = 2500;
    const setup = {
      side: 'BUY' as const,
      entryTime: 100,
      entryPrice: entry,
      stopLoss: entry - 1,
      takeProfit1: entry + 1.5,
      takeProfit2: entry + 3,
      takeProfit3: entry + 4.5,
    };
    const bars: PriceBar[] = [
      bar(120, entry, entry + 2, entry - 0.2, entry + 1),
      bar(300, entry + 1, entry + 1.6, entry - 0.05, entry + 1.4),
      bar(600, entry + 1.2, entry + 1.3, entry - 0.1, entry + 1.1),
    ];
    const outcome = simulateMtfTrendLadder(setup, bars, 'XAUUSD');
    expect(outcome.tp1Hit).toBe(true);
    expect(outcome.exit).toBe('STOP_LOSS');
    // Best move +2 (first bar high) → stop locked at entry + 1, hit on the second bar.
    expect(outcome.exitPrice).toBe(entry + 1);
  });

  it('scan returns only setups with closed-bar entry timing', () => {
    const start = 1_700_000_000;
    const h4: PriceBar[] = trendingBars(start, SMC_PERIOD_SEC.H4, 80, 2400, 1.2);
    const h1: PriceBar[] = trendingBars(start, SMC_PERIOD_SEC.H1, 320, 2400, 0.35);
    const m15: PriceBar[] = trendingBars(start, SMC_PERIOD_SEC.M15, 1280, 2400, 0.08);
    const m5: PriceBar[] = trendingBars(start, SMC_PERIOD_SEC.M5, 3840, 2400, 0.025);
    const bars: MtfTrendBarSet = { m5, m15, h1, h4 };
    const setups = scanMtfTrendFollowingSetups(bars, {}, 'XAUUSD', start + SMC_PERIOD_SEC.H4 * 40);
    for (const row of setups) {
      expect(row.entryTime).toBeGreaterThan(row.signalTime);
    }
  });
});
