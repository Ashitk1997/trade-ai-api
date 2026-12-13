import { PriceBar } from './strategy.types';
import {
  istCalendarDate,
  istClockParts,
  isIstMarketWeekend,
  sessionBreakoutIstWindows,
} from './strategy-ist-calendar.util';
import {
  scanXauusdSessionBreakoutSetups,
  simulateXauusdSessionBreakoutExit,
} from './xauusd-session-breakout.strategy';

const IST_OFFSET = 5.5 * 3600;

function barAt(
  istY: number,
  istM: number,
  istD: number,
  istHour: number,
  istMin: number,
  o: number,
  h: number,
  l: number,
  c: number,
): PriceBar {
  const utcMs = Date.UTC(istY, istM - 1, istD, istHour, istMin) - IST_OFFSET * 1000;
  return { time: Math.floor(utcMs / 1000), open: o, high: h, low: l, close: c };
}

describe('XAUUSD session breakout', () => {
  it('uses winter session clocks Nov–Mar', () => {
    expect(sessionBreakoutIstWindows(1)).toEqual([
      { slot: 'morning', hour: 3, minute: 30 },
      { slot: 'afternoon', hour: 12, minute: 30 },
    ]);
    expect(sessionBreakoutIstWindows(8)).toEqual([
      { slot: 'morning', hour: 2, minute: 30 },
      { slot: 'afternoon', hour: 11, minute: 30 },
    ]);
  });

  it('maps IST bar opens for session windows', () => {
    const morning = barAt(2026, 1, 15, 3, 30, 1, 2, 0, 1);
    const afternoon = barAt(2026, 1, 15, 12, 30, 1, 2, 0, 1);
    expect(isIstMarketWeekend(morning.time)).toBe(false);
    expect(istCalendarDate(morning.time)).toBe(istCalendarDate(afternoon.time));
    expect(istClockParts(morning.time)).toMatchObject({ hour: 3, minute: 30 });
    expect(istClockParts(afternoon.time)).toMatchObject({ hour: 12, minute: 30 });
  });

  it('buys on afternoon high break with capped SL and fixed TPs', () => {
    const bars: PriceBar[] = [];
    bars.push(barAt(2026, 1, 15, 12, 30, 2650, 2655, 2649, 2652));
    bars.push(barAt(2026, 1, 15, 12, 45, 2653, 2656, 2652.5, 2655.5));

    const setups = scanXauusdSessionBreakoutSetups(bars, {}, 'XAUUSD');
    expect(setups).toHaveLength(1);
    const setup = setups[0];
    expect(setup.side).toBe('BUY');
    expect(setup.session).toBe('afternoon');
    expect(setup.entryPrice).toBe(2655);
    expect(setup.stopLoss).toBe(2649);
    expect(setup.takeProfit1).toBe(2665);
    expect(setup.takeProfit2).toBe(2670);
    expect(setup.takeProfit3).toBe(2675);
    expect(setup.reason).toContain('100/150/200 pips');
  });

  it('backtest SL can hit on the entry candle', () => {
    const bars: PriceBar[] = [];
    bars.push(barAt(2026, 6, 10, 2, 30, 2400, 2402, 2395, 2398));
    bars.push(barAt(2026, 6, 10, 2, 45, 2394, 2403, 2390, 2392));
    const setups = scanXauusdSessionBreakoutSetups(bars, {}, 'XAUUSD');
    expect(setups).toHaveLength(1);
    const outcome = simulateXauusdSessionBreakoutExit(
      {
        side: setups[0].side,
        entry: setups[0].entryPrice,
        stopLoss: setups[0].stopLoss,
        tp1: setups[0].takeProfit1,
        tp2: setups[0].takeProfit2,
        tp3: setups[0].takeProfit3,
        time: setups[0].entryTime,
      },
      bars,
      'LADDER',
    );
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.exitPrice).toBe(setups[0].stopLoss);
  });

  it('caps SELL stop at max SL price points from backtest params', () => {
    const bars: PriceBar[] = [];
    bars.push(barAt(2026, 6, 10, 2, 30, 2400, 2415, 2395, 2400));
    bars.push(barAt(2026, 6, 10, 2, 45, 2397, 2399, 2393.5, 2394));
    const setups = scanXauusdSessionBreakoutSetups(bars, { stopLossPoints: 3 }, 'XAUUSD');
    expect(setups).toHaveLength(1);
    expect(setups[0].stopLoss).toBe(2398);
  });

  it('TP1 vs TP3 simulation exit differently when only TP1 is reached', () => {
    const bars: PriceBar[] = [];
    bars.push(barAt(2026, 1, 15, 12, 30, 2650, 2655, 2649, 2652));
    bars.push(barAt(2026, 1, 15, 12, 45, 2653, 2666, 2652.5, 2665));
    const setups = scanXauusdSessionBreakoutSetups(bars, {}, 'XAUUSD');
    expect(setups).toHaveLength(1);
    const base = {
      side: setups[0].side,
      entry: setups[0].entryPrice,
      stopLoss: setups[0].stopLoss,
      tp1: setups[0].takeProfit1,
      tp2: setups[0].takeProfit2,
      tp3: setups[0].takeProfit3,
      time: setups[0].entryTime,
    };
    const tp1 = simulateXauusdSessionBreakoutExit(base, bars, 'TP1');
    const tp3 = simulateXauusdSessionBreakoutExit(base, bars, 'TP3');
    expect(tp1.exit).toBe('TARGET_1');
    expect(tp3.exit).toBe('OPEN');
    expect(tp1.exitPrice).toBe(setups[0].takeProfit1);
  });

  it('sells on morning low break', () => {
    const bars: PriceBar[] = [];
    bars.push(barAt(2026, 6, 10, 2, 30, 2400, 2402, 2395, 2398));
    bars.push(barAt(2026, 6, 10, 2, 45, 2397, 2399, 2393.5, 2394));

    const setups = scanXauusdSessionBreakoutSetups(bars, {}, 'XAUUSD');
    expect(setups).toHaveLength(1);
    expect(setups[0].side).toBe('SELL');
    expect(setups[0].entryPrice).toBe(2395);
    expect(setups[0].stopLoss).toBe(2402);
  });
});