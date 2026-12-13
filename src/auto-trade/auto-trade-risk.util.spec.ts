import { buildExitPrices, isOppositeSignal, roundPrice } from './auto-trade-risk.util';

describe('auto-trade-risk.util', () => {
  it('builds buy SL/TP from point distance', () => {
    const levels = buildExitPrices({
      symbol: 'XAUUSD',
      side: 'BUY',
      entryPrice: 2650,
      stopLossPoints: 5,
      takeProfitPoints: 10,
    });
    expect(levels.stopLoss).toBe(2645);
    expect(levels.takeProfit).toBe(2660);
  });

  it('builds sell SL/TP from point distance', () => {
    const levels = buildExitPrices({
      symbol: 'XAUUSD',
      side: 'SELL',
      entryPrice: 2650,
      stopLossPoints: 5,
      takeProfitPoints: 10,
    });
    expect(levels.stopLoss).toBe(2655);
    expect(levels.takeProfit).toBe(2640);
  });

  it('rounds gold prices to 2 decimals', () => {
    expect(roundPrice('XAUUSDm', 2650.126)).toBe(2650.13);
  });

  it('detects opposite signal for exit', () => {
    expect(isOppositeSignal('BUY', 'SELL')).toBe(true);
    expect(isOppositeSignal('BUY', 'HOLD')).toBe(false);
  });
});
