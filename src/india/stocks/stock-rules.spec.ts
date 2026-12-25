import { scanIchimoku } from '../../strategies/ichimoku-cloud.strategy';
import { NIFTY_500 } from './nifty500';
import { parseStockList } from './stock-engine.service';
import { stockDigest } from './stock-messages';
import {
  followStock, groupBars, lastClosedStockBar, longBars, MONTH_TF, newStockTrade, periodClose, priceFactor, splitToday, stockLines, StockTrade, stockYear, WEEK_TF,
} from './stock-rules';
import type { StockSignal } from './stock.schemas';
import { ist, walk } from './stocks.test-data';

describe('Nifty 500 rules', () => {
  it('knows when candles close; the last one of the day at 15:30', () => {
    expect(lastClosedStockBar(ist('09:29'), 15)).toBeNull();
    expect(lastClosedStockBar(ist('09:30'), 15)).toBe(ist('09:15'));
    expect(lastClosedStockBar(ist('15:29'), 60)).toBe(ist('14:15'));
    expect(lastClosedStockBar(ist('15:30'), 60)).toBe(ist('15:15'));
    expect(lastClosedStockBar(ist('15:30'), 30)).toBe(ist('15:15'));
    expect(lastClosedStockBar(ist('15:44'), 1440)).toBeNull();
    expect(lastClosedStockBar(ist('15:45'), 1440)).toBe(ist('00:00'));
    expect(lastClosedStockBar(ist('12:00', '2026-12-19'), 15)).toBeNull();
  });

  it('closes a week on Friday and a month on its last weekday; after a holiday on the next trading day', () => {
    const at = (time: string, day: string) => ist(time, day);
    expect(lastClosedStockBar(at('15:45', '2026-12-17'), WEEK_TF)).toBe(at('00:00', '2026-12-07'));
    expect(lastClosedStockBar(at('15:44', '2026-12-18'), WEEK_TF)).toBe(at('00:00', '2026-12-07'));
    expect(lastClosedStockBar(at('15:45', '2026-12-18'), WEEK_TF)).toBe(at('00:00', '2026-12-14'));
    expect(lastClosedStockBar(at('09:16', '2026-12-21'), WEEK_TF)).toBe(at('00:00', '2026-12-14'));
    expect(lastClosedStockBar(at('16:00', '2026-12-30'), MONTH_TF)).toBe(at('00:00', '2026-11-01'));
    expect(lastClosedStockBar(at('16:00', '2026-12-31'), MONTH_TF)).toBe(at('00:00', '2026-12-01'));
    expect(lastClosedStockBar(at('16:00', '2026-10-30'), MONTH_TF)).toBe(at('00:00', '2026-10-01')); // a Friday, the 31st is a Saturday
    expect(lastClosedStockBar(at('09:16', '2027-01-01'), MONTH_TF)).toBe(at('00:00', '2026-12-01'));
    expect(periodClose(at('00:00', '2026-12-14'), WEEK_TF)).toBe(at('15:30', '2026-12-18'));
    expect(periodClose(at('00:00', '2026-10-01'), MONTH_TF)).toBe(at('15:30', '2026-10-30'));
  });

  it('continues old weeks and months with the day candles', () => {
    const bar = (day: string, price: number) => ({ time: ist('00:00', day), open: price, high: price + 1, low: price - 1, close: price });
    const days = [bar('2026-12-03', 3), bar('2026-12-04', 4), bar('2026-12-07', 7), bar('2026-12-11', 11), bar('2026-12-14', 14)];
    const older = [bar('2026-11-23', 1), bar('2026-11-30', 2), bar('2026-12-07', 99)];
    expect(longBars(older, days, WEEK_TF)).toEqual([
      older[0], older[1], { time: ist('00:00', '2026-12-07'), open: 7, high: 12, low: 6, close: 11 }, bar('2026-12-14', 14),
    ]);
    expect(longBars([], days, MONTH_TF)).toEqual([{ time: ist('00:00', '2026-12-01'), open: 3, high: 15, low: 2, close: 14 }]);
    expect(longBars(older, [], WEEK_TF)).toEqual(older);
  });

  it('gives the results of whole years only, and the range of 52 weeks', () => {
    const bar = (day: string, price: number) => ({ time: ist('00:00', day), open: price, high: price + 1, low: price - 1, close: price });
    const months = [bar('2023-06-01', 80), bar('2023-12-01', 100), bar('2024-12-01', 150), bar('2025-12-01', 120), bar('2026-12-01', 130)];
    const days = [bar('2025-12-01', 500), bar('2026-02-02', 90), bar('2026-12-15', 130)];
    expect(stockYear('A', months, days, ist('12:00'))).toEqual({ symbol: 'A', close: 130, base: 120, years: [-20, 50, null, null, null], high: 131, low: 89 });
    expect(stockYear('B', months.slice(-1), days.slice(-1), ist('12:00'))).toEqual({ symbol: 'B', close: 130, years: [null, null, null, null, null], high: 131, low: 129 });
    expect(stockYear('C', [], [], 0)).toBeNull();
  });

  it('groups from 09:15 and leaves out what lies after the close', () => {
    const at = ['09:15', '09:45', '10:15', '15:15', '15:30'];
    const bars = at.map((time, i) => ({ time: ist(time), open: i, high: i + 1, low: i - 1, close: i }));
    expect(groupBars(bars, 60)).toEqual([
      { time: ist('09:15'), open: 0, high: 2, low: -1, close: 1 }, { ...bars[2], time: ist('10:15') }, { ...bars[3], time: ist('15:15') },
    ]);
  });

  it('read candle by candle it finds the same trades as the backtest', () => {
    let compared = 0;
    for (const seed of [3, 11, 29, 57]) {
      const bars = walk(900, seed, (i) => i * 900);
      const found: StockTrade[] = [];
      let open: StockTrade | null = null;
      for (let end = 1; end <= bars.length; end += 1) {
        const part = bars.slice(Math.max(0, end - 400), end);
        const lines = stockLines(part);
        if (open) {
          open = followStock(open, part, lines).trade;
          if (open.exitReason) { found.push(open); open = null; }
        } else open = newStockTrade(part, lines);
      }
      if (open) found.push(open);
      const expected = scanIchimoku(bars, {}).trades.filter((trade) => trade.time >= bars[80].time);
      expect(found.map((trade) => [trade.side, trade.barTime, trade.entry, trade.exitTime, trade.exitReason, trade.parts.map((part) => [part.part, part.time])]))
        .toEqual(expected.map((trade) => {
          const last = trade.legs[trade.legs.length - 1];
          const end = trade.open ? undefined : last;
          return [trade.side, trade.time, trade.entry, end?.time, end?.reason,
            trade.legs.filter((leg) => (leg.reason === 'CONVERSION' || leg.reason === 'BASE') && !(end && leg.time === end.time)).map((leg) => [leg.reason, leg.time])];
        }));
      compared += found.length;
    }
    expect(compared).toBeGreaterThan(15);
  });

  it('sees a split', () => {
    const bars = walk(20, 5, (i) => ist('00:00') + (i - 19) * 86_400);
    const half = bars.map((bar, i) => (i < 19 ? { ...bar, close: bar.close / 2 } : bar));
    expect(priceFactor(bars, bars)).toBe(1);
    expect(priceFactor(bars, half)).toBeCloseTo(0.5);
    expect(splitToday(bars, ist('00:00'))).toBe(false);
    expect(splitToday([...bars.slice(0, 19), { ...bars[19], open: bars[18].close / 2 }], ist('00:00'))).toBe(true);
  });

  it('reads the NSE list only when it is whole', () => {
    const csv = ['Company Name,Industry,Symbol,Series,ISIN Code', ...NIFTY_500.map(([symbol, isin, name, industry]) => `${name},${industry},${symbol},EQ,${isin}`)];
    expect(parseStockList(csv.join('\n'))).toEqual(NIFTY_500);
    expect(parseStockList(csv.slice(0, 100).join('\n'))).toBeUndefined();
    expect(parseStockList('<html>blocked</html>')).toBeUndefined();
  });

  it('splits a long digest and keeps every stock', () => {
    const entries = Array.from({ length: 200 }, (_, i): StockSignal => ({
      symbol: `S${i}&`, timeframe: 1440, side: 'BUY', barTime: 1, entry: 100, stopLoss: 95, parts: [], readTo: 1, open: true, seeded: false,
    }));
    const messages = stockDigest(1440, ist('15:30'), { entries, parts: [], exits: [] });
    expect(messages.length).toBeGreaterThan(1);
    expect(Math.max(...messages.map((text) => text.length))).toBeLessThan(4_096);
    expect(messages.join('\n').match(/<b>S\d+&amp;<\/b>/g)).toHaveLength(200);
    expect(stockDigest(15, 1, { entries: [], parts: [], exits: [] })).toEqual([]);
  });
});
