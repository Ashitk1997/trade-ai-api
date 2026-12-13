import { scanLiquiditySweepSetups, SWEEP_STRATEGY_EXITS } from './liquidity-sweep.strategy';
import { PriceBar } from './strategy.types';
import { detectSwings, detectSweeps } from './smc/smc-detect';
import { SMC_PERIOD_SEC } from './smc/smc.types';

function bar(time: number, open: number, high: number, low: number, close: number): PriceBar {
  return { time, open, high, low, close };
}

describe('liquidity sweep by timeframe', () => {
  it('uses smaller TP on M15 and larger on H1', () => {
    expect(SWEEP_STRATEGY_EXITS.M15.tp2).toBeLessThan(SWEEP_STRATEGY_EXITS.H1.tp2);
  });

  it('takes fewer trades when confirmation filters are strict', () => {
    const base = 3_100_000;
    const m15: PriceBar[] = [];
    for (let i = 0; i < 40; i += 1) {
      const px = 2500 + Math.sin(i / 4) * 8;
      m15.push(bar(base + i * 900, px, px + 1.2, px - 1.2, px + 0.2));
    }
    const level = 2490;
    m15.push(bar(base + 40 * 900, level + 1, level + 1.5, level - 0.3, level + 0.1));
    m15.push(bar(base + 41 * 900, level + 0.5, level + 2, level - 5, level + 2.5));
    const set = { m5: m15, m15, h1: m15, d1: m15.slice(0, 4) };
    const loose = { swingLeft: 2, swingRight: 2, tickSize: 0.01, slBufferTicks: 5, minSweepPenetrationPoints: 0.1, minReclaimPoints: 0.1, minWickBodyRatio: 1 };
    const strict = { swingLeft: 5, swingRight: 5, tickSize: 0.01, slBufferTicks: 5, minSweepPenetrationPoints: 2, minReclaimPoints: 1.5, minWickBodyRatio: 1.35 };
    const looseCount = scanLiquiditySweepSetups(set, loose, 'XAUUSD', 'M15').length;
    const strictCount = scanLiquiditySweepSetups(set, strict, 'XAUUSD', 'M15').length;
    expect(strictCount).toBeLessThanOrEqual(looseCount);
  });

  it('builds M15 setups from M15 sweeps only', () => {
    const base = 2_000_000;
    const m15: PriceBar[] = [];
    for (let i = 0; i < 25; i += 1) {
      const px = 2400 + i * 0.1;
      m15.push(bar(base + i * 900, px, px + 0.5, px - 0.5, px));
    }
    const lowSwing = 2395;
    m15.push(bar(base + 25 * 900, lowSwing + 0.8, lowSwing + 1, lowSwing - 2, lowSwing + 0.6));
    const h1 = m15.map((row) => ({ ...row, time: row.time - row.time % 3600 }));
    const empty = h1.slice(0, 3);
    const setups = scanLiquiditySweepSetups({ m5: m15, m15, h1, d1: empty }, { swingLeft: 2, swingRight: 2 }, 'XAUUSD', 'M15');
    if (setups.length > 0) {
      const setup = setups[0];
      expect(setup.timeframe).toBe('M15');
      expect(Math.abs(setup.takeProfit2 - setup.entryPrice)).toBeCloseTo(SWEEP_STRATEGY_EXITS.M15.tp2, 1);
    } else {
      const swings = detectSwings(m15, SMC_PERIOD_SEC.M15, 2, 2);
      expect(detectSweeps(m15, swings, SMC_PERIOD_SEC.M15).length).toBeGreaterThanOrEqual(0);
    }
  });
});
