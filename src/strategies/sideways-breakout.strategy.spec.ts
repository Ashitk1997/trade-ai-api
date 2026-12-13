import { PriceBar, StrategyParams } from './strategy.types';
import { scanSidewaysBreakoutSetups, simulateSidewaysTrades } from './sideways-breakout.strategy';

function bar(index: number, open: number, high: number, low: number, close: number): PriceBar {
  return { time: 1_700_000_000 + index * 300, open, high, low, close };
}

const params: StrategyParams = {
  rangeLookback: 20,
  adxPeriod: 14,
  adxRangeMax: 20,
  adxBreakoutMin: 20,
  atrPeriod: 14,
  rangeMinAtr: 0.8,
  rangeMaxAtr: 4,
  rsiPeriod: 14,
  rsiBuyMax: 45,
  rsiSellMin: 55,
  fastPeriod: 9,
  midPeriod: 15,
  emaSlowPeriod: 30,
  zoneAtr: 0.35,
  minWickBodyRatio: 0.8,
  retestWindow: 8,
  maxTradesPerDay: 5,
  stopLossPoints: 10,
  takeProfitPoints: 20,
  takeProfit2Points: 20,
  takeProfit3Points: 20,
};

describe('Sideways + Breakout Pro', () => {
  it('buys a bullish rejection at support while the market is sideways', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 70; i += 1) {
      const close = i < 25 ? (i % 2 === 0 ? 2500.4 : 2500) : 2501.4 - (i - 25) * 0.055;
      bars.push(bar(i, close, 2502, 2498.8, close));
    }
    bars.push(bar(70, 2498.95, 2499.3, 2498.2, 2499.02));
    bars.push(bar(71, 2499.02, 2499.4, 2498.9, 2499.2));

    const setups = scanSidewaysBreakoutSetups(bars, params, 'XAUUSD');
    const buy = setups.find((setup) => setup.kind === 'RANGE' && setup.side === 'BUY');
    expect(buy).toBeDefined();
    expect(Math.abs(buy!.entryPrice - buy!.stopLoss)).toBeCloseTo(10, 2);
    expect(Math.abs(buy!.takeProfit1 - buy!.entryPrice)).toBeCloseTo(20, 2);
    expect(simulateSidewaysTrades(bars, buy ? [buy] : [], 'tp1')).toHaveLength(1);
  });

  it('buys a breakout only after price retests the range high', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 50; i += 1) {
      const close = i % 2 === 0 ? 2501 : 2499;
      bars.push(bar(i, close, 2510, 2490, close));
    }
    for (let i = 50; i < 75; i += 1) {
      const close = 2490 + (i - 50) * 0.8;
      bars.push(bar(i, close - 0.6, close + 0.2, close - 0.7, close));
    }
    const level = 2510;
    bars.push(bar(75, level + 0.4, level + 1.8, level + 0.35, level + 1.5));
    bars.push(bar(76, level + 1.5, level + 2.4, level + 1.4, level + 2.1));
    bars.push(bar(77, level + 0.2, level + 1.3, level - 0.05, level + 0.85));
    bars.push(bar(78, level + 0.7, level + 1.3, level + 0.4, level + 1.1));

    const setups = scanSidewaysBreakoutSetups(bars, params, 'XAUUSD');
    const breakout = setups.find((setup) => setup.kind === 'BREAKOUT' && setup.side === 'BUY');
    expect(breakout).toBeDefined();
    expect(breakout!.signalTime).toBe(bars[77].time);
    expect(breakout!.entryPrice).toBeCloseTo(bars[78].open, 2);
    expect(setups.some((setup) => setup.kind === 'BREAKOUT' && setup.signalTime === bars[75].time)).toBe(false);
  });

  it('places a zone stop beyond the range and targets twice the risk', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 70; i += 1) {
      const close = i < 25 ? (i % 2 === 0 ? 2500.4 : 2500) : 2501.4 - (i - 25) * 0.055;
      bars.push(bar(i, close, 2502, 2498.8, close));
    }
    bars.push(bar(70, 2498.95, 2499.3, 2498.2, 2499.02));
    bars.push(bar(71, 2499.02, 2499.4, 2498.9, 2499.2));

    const setups = scanSidewaysBreakoutSetups(bars, {
      ...params,
      slBufferAtr: 0.1,
      minStopPoints: 1,
      maxStopPoints: 20,
    }, 'XAUUSD', 'zone');
    const buy = setups.find((setup) => setup.kind === 'RANGE' && setup.side === 'BUY');
    expect(buy).toBeDefined();
    const signal = bars.find((item) => item.time === buy!.signalTime);
    expect(buy!.fill).toBe('close');
    expect(buy!.entryTime).toBe(buy!.signalTime);
    expect(buy!.entryPrice).toBeCloseTo(signal!.close, 2);
    const risk = buy!.entryPrice - buy!.stopLoss;
    expect(risk).toBeGreaterThanOrEqual(1);
    expect(risk).toBeLessThanOrEqual(20);
    expect(buy!.takeProfit1 - buy!.entryPrice).toBeCloseTo(risk * 2, 2);
    expect(buy!.stopLoss).toBeLessThan(buy!.rangeLow);
  });

  it('sizes the stop from the signal-candle ATR and targets twice the risk', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 70; i += 1) {
      const close = i < 25 ? (i % 2 === 0 ? 2500.4 : 2500) : 2501.4 - (i - 25) * 0.055;
      bars.push(bar(i, close, 2502, 2498.8, close));
    }
    bars.push(bar(70, 2498.95, 2499.3, 2498.2, 2499.02));
    bars.push(bar(71, 2499.02, 2499.4, 2498.9, 2499.2));

    const setups = scanSidewaysBreakoutSetups(bars, {
      ...params,
      atrMultiplier: 2,
      minStopPoints: 1,
      maxStopPoints: 30,
      rewardMultiple: 2,
    }, 'XAUUSD', 'atr');
    const buy = setups.find((setup) => setup.kind === 'RANGE' && setup.side === 'BUY');
    expect(buy).toBeDefined();
    const signalIndex = bars.findIndex((item) => item.time === buy!.signalTime);
    expect(buy!.fill).toBe('next-open');
    expect(buy!.entryTime).toBe(bars[signalIndex + 1].time);
    expect(buy!.entryPrice).toBeCloseTo(bars[signalIndex + 1].open, 2);
    const risk = buy!.entryPrice - buy!.stopLoss;
    expect(risk).toBeGreaterThan(1);
    expect(risk).toBeLessThanOrEqual(30);
    expect(buy!.takeProfit1 - buy!.entryPrice).toBeCloseTo(risk * 2, 2);

    const capped = scanSidewaysBreakoutSetups(bars, {
      ...params,
      atrMultiplier: 100,
      minStopPoints: 1,
      maxStopPoints: 30,
    }, 'XAUUSD', 'atr');
    const cappedBuy = capped.find((setup) => setup.kind === 'RANGE' && setup.side === 'BUY');
    expect(cappedBuy!.entryPrice - cappedBuy!.stopLoss).toBeCloseTo(30, 2);
  });

  it('stops after five range trades in one day', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 40; i += 1) bars.push(bar(i, 2500, 2501, 2499, 2500));
    for (let n = 0; n < 8; n += 1) {
      const start = 40 + n * 8;
      for (let i = 0; i < 6; i += 1) bars.push(bar(start + i, 2500, 2501, 2499, 2499.7 - i * 0.02));
      bars.push(bar(start + 6, 2499.3, 2499.8, 2498.2, 2499.6));
      bars.push(bar(start + 7, 2499.6, 2500.1, 2499.4, 2499.9));
    }
    const setups = scanSidewaysBreakoutSetups(
      bars,
      { ...params, stopLossPoints: 0.4, takeProfitPoints: 0.8, maxTradesPerDay: 2 },
      'XAUUSD',
    );
    const rangeBuys = setups.filter((setup) => setup.kind === 'RANGE' && setup.side === 'BUY');
    expect(rangeBuys.length).toBe(2);
  });
});
