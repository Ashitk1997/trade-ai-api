import { evaluatePdMidSweepLive, scanPdMidSweep } from './pd-mid-sweep.strategy';
import { PriceBar } from './strategy.types';

const M15 = 900;
// Monday 2026-01-05 00:00 UTC: the previous day; Tuesday is traded.
const DAY1 = Date.parse('2026-01-05T00:00:00Z') / 1000;
const DAY2 = DAY1 + 86_400;

const flat = (time: number, price = 2650): PriceBar => ({ time, open: price, high: price + 1, low: price - 1, close: price });
const bar = (index: number, open: number, high: number, low: number, close: number): PriceBar => ({
  time: DAY2 + index * M15, open, high, low, close,
});

/** PDH 2700, PDL 2600, 50% 2650 (from the broker D1 candle). */
const d1: PriceBar[] = [
  { time: DAY1, open: 2650, high: 2700, low: 2600, close: 2650 },
  { time: DAY2, open: 2650, high: 2710, low: 2590, close: 2650 },
];
const day1Bars = Array.from({ length: 96 }, (_, i) => flat(DAY1 + i * M15));

const day2Bars: PriceBar[] = [
  bar(0, 2680, 2690, 2678, 2685), // above 50%, no sweep
  bar(1, 2690, 2705, 2688, 2695), // SELL: PDH swept, closed back inside → entry 2695, SL 2705
  bar(2, 2690, 2701, 2680, 2692), // looks like a setup, but a trade is open
  bar(3, 2690, 2690, 2645, 2660), // TP1 2650: half closed, SL to entry
  bar(4, 2660, 2696, 2655, 2690), // back to the entry: rest closed at 2695
  bar(5, 2620, 2625, 2595, 2605), // BUY: PDL swept → entry 2605, SL 2595
  bar(6, 2605, 2606, 2594, 2600), // SL
  bar(7, 2690, 2702, 2688, 2698), // SELL → entry 2698, SL 2708
  bar(8, 2698, 2699, 2640, 2645), // TP1
  bar(9, 2645, 2646, 2599, 2601), // TP2 2600
  bar(10, 2601, 2602, 2600, 2601),
];

describe('PDH/PDL 50% Sweep', () => {
  const bars = [...day1Bars, ...day2Bars];

  it('trades a sweep closed back inside: SL 10, TP1 50% (half, SL to entry), TP2 the opposite level', () => {
    const { trades, levels } = scanPdMidSweep(bars, {}, 'XAUUSD', d1);
    expect(levels.at(-1)).toMatchObject({ pdh: 2700, pdl: 2600, mid: 2650 });
    expect(trades.map((t) => [t.side, t.entry, t.stopLoss, t.tp1, t.tp2, t.exit, t.points])).toEqual([
      ['SELL', 2695, 2705, 2650, 2600, 'BREAKEVEN', 22.5],
      ['BUY', 2605, 2595, 2650, 2700, 'STOP_LOSS', -10],
      ['SELL', 2698, 2708, 2650, 2600, 'TARGET_2', 73],
    ]);
    expect(trades[0].time).toBe(DAY2 + M15);
  });

  it('needs the candle to open on the right side of 50% and to close back inside the level', () => {
    const noClose = [...day1Bars, bar(0, 2690, 2705, 2688, 2702)];
    expect(scanPdMidSweep(noClose, {}, 'XAUUSD', d1).trades).toEqual([]);
    const fromBelow = [...day1Bars, bar(0, 2640, 2705, 2638, 2695)];
    expect(scanPdMidSweep(fromBelow, {}, 'XAUUSD', d1).trades).toEqual([]);
  });

  it('live: signals on the closed sweep candle only, with a key and the levels', () => {
    const upToSetup = [...day1Bars, ...day2Bars.slice(0, 2)];
    const now = DAY2 + 2 * M15;
    const live = evaluatePdMidSweepLive({ symbol: 'XAUUSD', params: {}, bars: upToSetup, d1Bars: d1, nowSec: now });
    expect(live).toMatchObject({
      signal: 'SELL', entryPrice: 2695, stopLoss: 2705, takeProfit1: 2650, takeProfit2: 2600,
      alertKey: `PDH_PDL_MID_SWEEP:${DAY2 + M15}:SELL`,
    });
    // The sweep candle still forming: nothing yet.
    expect(evaluatePdMidSweepLive({ symbol: 'XAUUSD', params: {}, bars: upToSetup, d1Bars: d1, nowSec: now - 60 }).signal).toBe('HOLD');
    // One candle later: no new signal.
    const later = [...day1Bars, ...day2Bars.slice(0, 3)];
    expect(evaluatePdMidSweepLive({ symbol: 'XAUUSD', params: {}, bars: later, d1Bars: d1, nowSec: now + M15 }).signal).toBe('HOLD');
  });
});
