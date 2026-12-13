import { aggregateBars, yahooSymbolForMt5 } from './public-market-bars.util';

describe('public-market-bars', () => {
  it('maps XAUUSD to Yahoo gold futures', () => {
    expect(yahooSymbolForMt5('XAUUSD')).toBe('GC=F');
    expect(yahooSymbolForMt5('EURUSD')).toBe('EURUSD=X');
  });

  it('aggregates four one-hour bars into H4', () => {
    const hour = [
      { time: 1, open: 10, high: 11, low: 9, close: 10.5 },
      { time: 2, open: 10.5, high: 12, low: 10, close: 11 },
      { time: 3, open: 11, high: 11.5, low: 10.5, close: 10.8 },
      { time: 4, open: 10.8, high: 13, low: 10.2, close: 12.5 },
    ];
    const h4 = aggregateBars(hour, 4);
    expect(h4).toHaveLength(1);
    expect(h4[0]).toMatchObject({ time: 1, open: 10, high: 13, low: 9, close: 12.5 });
  });
});