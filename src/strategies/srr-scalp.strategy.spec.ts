import { PriceBar } from './strategy.types';
import { scanSrrSetups, simulateSrrTrades } from './srr-scalp.strategy';

const IST_OFFSET = 5.5 * 3600;

function barAt(istY: number, istM: number, istD: number, istHour: number, istMin: number, o: number, h: number, l: number, c: number): PriceBar {
  const utcMs = Date.UTC(istY, istM - 1, istD, istHour, istMin) - IST_OFFSET * 1000;
  return { time: Math.floor(utcMs / 1000), open: o, high: h, low: l, close: c };
}

describe('SRR scalp strategy', () => {
  it('detects a bearish range rejection after the opening range', () => {
    const bars: PriceBar[] = [];
    const base = 2500;
    for (let i = 0; i < 6; i += 1) {
      bars.push(barAt(2026, 1, 12, 13, i * 5, base, base + 2, base - 1, base + 1));
    }
    bars.push(barAt(2026, 1, 12, 13, 35, base + 1, base + 8, base, base + 6));
    bars.push(barAt(2026, 1, 12, 13, 40, base + 6, base + 7, base - 2, base - 1));
    bars.push(barAt(2026, 1, 12, 13, 45, base - 1, base, base - 3, base - 2));

    const params = {
      rangeCandles: 6,
      sweepMinPoints: 2,
      reclaimMinPoints: 1,
      minBodyRatio: 0.4,
      stopLossPoints: 5,
      takeProfitPoints: 8,
      takeProfit2Points: 12,
      sessionLondonStart: 12.5,
      sessionLondonEnd: 17,
      enableNySession: 0,
    };
    const setups = scanSrrSetups(bars, params, 'XAUUSD');
    expect(setups.length).toBeGreaterThanOrEqual(1);
    expect(setups[0].side).toBe('SELL');
    const trades = simulateSrrTrades(bars, setups, 'tp1');
    expect(trades.length).toBe(1);
    const riskPts = Math.abs(setups[0].entryPrice - setups[0].stopLoss);
    expect(riskPts).toBeGreaterThanOrEqual(5);
    expect(riskPts).toBeLessThanOrEqual(15);
  });
});
