import { PriceBar } from './strategy.types';
import { scanSilverBulletSetups } from './silver-bullet.strategy';
import { scanVolatilityBreakoutSetups } from './volatility-breakout.strategy';

const IST_OFFSET = 5.5 * 3600;

function barAt(hour: number, minute: number, open: number, high: number, low: number, close: number): PriceBar {
  const utcMs = Date.UTC(2026, 0, 12, hour, minute) - IST_OFFSET * 1000;
  return { time: Math.floor(utcMs / 1000), open, high, low, close };
}

describe('ICT Silver Bullet', () => {
  it('sells a fair value gap after a buy-side sweep inside the IST window', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 10; i += 1) {
      bars.push(barAt(10, i * 5, 2500, 2505, 2490, 2500));
    }
    bars.push(
      barAt(18, 30, 2506, 2508, 2502, 2503),
      barAt(18, 35, 2503, 2503.2, 2498, 2498.5),
      barAt(18, 40, 2498.5, 2498.8, 2496, 2496.5),
      barAt(18, 45, 2497, 2500, 2496.5, 2498),
      barAt(18, 50, 2498, 2499, 2495, 2496),
    );
    const setups = scanSilverBulletSetups(bars, { slBufferPoints: 0.3, rewardMultiple: 2 }, 'XAUUSD');
    expect(setups).toHaveLength(1);
    const sell = setups[0];
    expect(sell.side).toBe('SELL');
    expect(sell.entryPrice).toBeCloseTo(2498.8, 2);
    expect(sell.stopLoss).toBeCloseTo(2508.3, 2);
    expect(sell.entryPrice - sell.takeProfit1).toBeCloseTo((sell.stopLoss - sell.entryPrice) * 2, 2);
  });
});

describe('Volatility breakout', () => {
  it('buys a close above the Donchian high when ATR expands', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 40; i += 1) {
      bars.push({ time: 1_700_000_000 + i * 300, open: 100.4, high: 101, low: 100, close: 100.5 });
    }
    bars.push({ time: 1_700_000_000 + 40 * 300, open: 100.8, high: 104, low: 100.6, close: 103.5 });
    bars.push({ time: 1_700_000_000 + 41 * 300, open: 103.5, high: 104.2, low: 103.2, close: 104 });
    const setups = scanVolatilityBreakoutSetups(bars, {
      donchianPeriod: 20,
      atrPeriod: 14,
      atrAvgBars: 5,
      slAtrMultiplier: 1.5,
      trailAtrMultiplier: 2,
      rewardMultiple: 2,
    }, 'XAUUSD');
    const buy = setups.find((setup) => setup.side === 'BUY');
    expect(buy).toBeDefined();
    expect(buy!.entryPrice).toBeCloseTo(103.5, 2);
    const risk = buy!.entryPrice - buy!.stopLoss;
    expect(risk).toBeGreaterThan(1);
    expect(buy!.takeProfit1 - buy!.entryPrice).toBeCloseTo(risk * 2, 1);
    expect(buy!.trailExitTime).toBeGreaterThan(buy!.entryTime);
  });
});
