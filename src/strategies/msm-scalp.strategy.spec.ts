import { PriceBar } from './strategy.types';
import { scanMsmSetups } from './msm-scalp.strategy';

const IST_OFFSET = 5.5 * 3600;

function barAt(istY: number, istM: number, istD: number, istHour: number, istMin: number, o: number, h: number, l: number, c: number): PriceBar {
  const utcMs = Date.UTC(istY, istM - 1, istD, istHour, istMin) - IST_OFFSET * 1000;
  return { time: Math.floor(utcMs / 1000), open: o, high: h, low: l, close: c };
}

describe('MSM scalp strategy', () => {
  it('emits confirmed breakout after signal + confirm candles', () => {
    const bars: PriceBar[] = [];
    const base = 2400;
    for (let i = 0; i < 4; i += 1) {
      bars.push(barAt(2026, 2, 10, 13, i, base, base + 1, base - 0.5, base + 0.5));
    }
    bars.push(barAt(2026, 2, 10, 13, 4, base + 0.5, base + 2.2, base + 0.4, base + 2));
    bars.push(barAt(2026, 2, 10, 13, 5, base + 2, base + 2.5, base + 1.6, base + 2.3));
    bars.push(barAt(2026, 2, 10, 13, 6, base + 2.3, base + 2.35, base + 2.1, base + 2.25));

    const params = {
      rangeCandles: 4,
      breakoutMinPoints: 0.3,
      sweepMinPoints: 1,
      reclaimMinPoints: 0.5,
      minBodyRatio: 0.3,
      confirmMinBodyRatio: 0.25,
      requireConfirmCandle: 1,
      confirmPullbackMaxPoints: 0.5,
      minRangePoints: 0.3,
      maxRangePoints: 10,
      cooldownBars: 1,
      maxTradesPerDay: 10,
      useEmaFilter: 0,
      enableNySession: 0,
      stopLossPoints: 4,
      takeProfitPoints: 6,
      takeProfit2Points: 10,
    };
    const setups = scanMsmSetups(bars, params, 'XAUUSD');
    expect(setups.length).toBe(1);
    expect(setups[0].side).toBe('BUY');
    expect(setups[0].reason).toContain('confirmed');
    expect(Math.abs(setups[0].entryPrice - setups[0].stopLoss)).toBeCloseTo(4, 2);
  });

  it('skips single-candle breakout without confirmation', () => {
    const bars: PriceBar[] = [];
    const base = 2400;
    for (let i = 0; i < 4; i += 1) {
      bars.push(barAt(2026, 2, 10, 13, i, base, base + 1, base - 0.5, base + 0.5));
    }
    bars.push(barAt(2026, 2, 10, 13, 4, base + 0.5, base + 6, base + 0.5, base + 5));
    bars.push(barAt(2026, 2, 10, 13, 5, base + 5, base + 5.2, base + 0.8, base + 1));

    const params = {
      rangeCandles: 4,
      breakoutMinPoints: 0.3,
      sweepMinPoints: 1,
      reclaimMinPoints: 0.5,
      minBodyRatio: 0.3,
      confirmMinBodyRatio: 0.3,
      requireConfirmCandle: 1,
      confirmPullbackMaxPoints: 0.35,
      minRangePoints: 0.3,
      maxRangePoints: 10,
      cooldownBars: 1,
      maxTradesPerDay: 10,
      useEmaFilter: 0,
      enableNySession: 0,
      stopLossPoints: 4,
      takeProfitPoints: 6,
      takeProfit2Points: 10,
    };
    expect(scanMsmSetups(bars, params, 'XAUUSD')).toHaveLength(0);
  });
});
