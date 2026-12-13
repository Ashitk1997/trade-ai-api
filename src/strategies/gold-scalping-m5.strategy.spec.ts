import { evaluateGoldScalpingM5Live, scanGoldScalpingM5Setups } from './gold-scalping-m5.strategy';
import { PriceBar } from './strategy.types';
import { SMC_PERIOD_SEC } from './smc/smc.types';

function candle(time: number, open: number, close: number, wick = 1): PriceBar {
  return {
    time,
    open,
    high: Math.max(open, close) + wick,
    low: Math.min(open, close) - wick,
    close,
  };
}

describe('Gold Scalping (M5)', () => {
  it('enters on the next M5 open after a green signal and uses the M1 wick for SL', () => {
    const start = 1_700_000_000;
    const signal = candle(start, 2390, 2400, 5);
    const next = candle(start + SMC_PERIOD_SEC.M5, 2398, 2402, 3);
    const m1 = Array.from({ length: 5 }, (_, index) => ({
      time: start + index * 60,
      open: 2395,
      high: 2397,
      low: index === 4 ? 2388 : 2390,
      close: 2395,
    }));

    const [setup] = scanGoldScalpingM5Setups(
      [signal, next],
      m1,
      { slBufferPoints: 1, stopLossPoints: 20 },
      'XAUUSD',
    );
    expect(setup?.side).toBe('BUY');
    expect(setup?.entryTime).toBe(next.time);
    expect(setup?.stopLoss).toBe(2387);
    const [capped] = scanGoldScalpingM5Setups([signal, next], m1, { slBufferPoints: 1 }, 'XAUUSD');
    expect(capped?.stopLoss).toBe(2388);
    expect(setup?.takeProfit1).toBeGreaterThan(setup!.entryPrice);
  });

  it('enters sell after a red M5 candle', () => {
    const start = 1_700_000_000;
    const m5 = [candle(start, 2410, 2400, 5), candle(start + 300, 2402, 2396, 3)];
    const m1 = Array.from({ length: 5 }, (_, index) => candle(start + index * 60, 2408, 2406, 2));
    const [setup] = scanGoldScalpingM5Setups(m5, m1, { slBufferPoints: 1 }, 'XAUUSD');
    expect(setup?.side).toBe('SELL');
  });

  it('waits for the M5 candle to close before producing an entry', () => {
    const start = 1_700_000_000;
    jest.spyOn(Date, 'now').mockReturnValue((start + 120) * 1000);
    const m5 = [{ ...candle(start, 2395, 2396), high: 2398, low: 2390 }];
    const m1 = Array.from({ length: 5 }, (_, index) => candle(start + index * 60, 2395, 2396, 1));
    const live = evaluateGoldScalpingM5Live({
      symbol: 'XAUUSD',
      params: { slBufferPoints: 1, stopLossPoints: 10 },
      goldScalpM5Bars: { m5, m1 },
      ask: 2400,
      bid: 2399,
    });
    expect(live.signal).toBe('HOLD');
    expect(live.note).toContain('current M5 candle to close');
    jest.restoreAllMocks();
  });

  it('enters at the new M5 open using the just-closed candle color, ignoring the forming candle color', () => {
    const start = 1_700_000_000;
    jest.spyOn(Date, 'now')
      .mockReturnValueOnce((start + 120) * 1000)
      .mockReturnValueOnce((start + SMC_PERIOD_SEC.M5) * 1000);
    const signal = candle(start, 2390, 2400, 5);
    const newForming = candle(start + SMC_PERIOD_SEC.M5, 2402, 2398, 3);
    const m1 = Array.from({ length: 5 }, (_, index) => ({
      time: start + index * 60,
      open: 2395,
      high: 2397,
      low: index === 4 ? 2390 : 2392,
      close: 2395,
    }));
    const commonInput = {
      symbol: 'XAUUSD',
      params: { slBufferPoints: 1, stopLossPoints: 10 },
      goldScalpM5Bars: { m5: [signal, newForming], m1 },
    };

    const beforeClose = evaluateGoldScalpingM5Live({
      ...commonInput,
      goldScalpM5Bars: { m5: [signal], m1 },
      ask: 2400,
      bid: 2399,
    });
    const afterClose = evaluateGoldScalpingM5Live({
      ...commonInput,
      ask: 2399,
      bid: 2398,
    });

    expect(beforeClose.signal).toBe('HOLD');
    expect(afterClose.signal).toBe('BUY');
    expect(afterClose.entryPrice).toBe(newForming.open);
    expect(afterClose.alertKey).not.toContain(':forming:');
    jest.restoreAllMocks();
  });
});