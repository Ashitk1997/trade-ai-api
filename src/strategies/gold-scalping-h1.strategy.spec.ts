import { evaluateGoldScalpingH1Live, scanGoldScalpingH1Setups } from './gold-scalping-h1.strategy';
import { PriceBar } from './strategy.types';
import { SMC_PERIOD_SEC } from './smc/smc.types';

function h1Bar(time: number, o: number, c: number, pad = 2): PriceBar {
  const high = Math.max(o, c) + pad;
  const low = Math.min(o, c) - pad;
  return { time, open: o, high, low, close: c };
}

function m15Series(h1Start: number, count = 8, side: 'BUY' | 'SELL' = 'BUY'): PriceBar[] {
  const rows: PriceBar[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = h1Start + i * SMC_PERIOD_SEC.M15;
    rows.push(
      side === 'BUY'
        ? { time: t, open: 2395, high: 2396, low: 2390, close: 2395 }
        : { time: t, open: 2410, high: 2412, low: 2405, close: 2410 },
    );
  }
  return rows;
}

describe('gold scalping H1 strategy', () => {
  it('builds buy on green H1 with entry at next H1 open', () => {
    const t0 = 1_700_000_000;
    const signal = h1Bar(t0, 2390, 2400, 5);
    const entryBar = h1Bar(t0 + SMC_PERIOD_SEC.H1, 2398, 2402, 3);
    const h1 = [signal, entryBar];
    const m15 = m15Series(t0);
    const setups = scanGoldScalpingH1Setups(h1, m15, { slBufferPoints: 1 }, 'XAUUSD');
    expect(setups.length).toBe(1);
    expect(setups[0]?.side).toBe('BUY');
    expect(setups[0]?.entryTime).toBe(entryBar.time);
  });

  it('builds sell on red H1', () => {
    const t0 = 1_700_000_000;
    const signal = h1Bar(t0, 2410, 2400, 5);
    const entryBar = h1Bar(t0 + SMC_PERIOD_SEC.H1, 2402, 2396, 3);
    const setups = scanGoldScalpingH1Setups([signal, entryBar], m15Series(t0, 8, 'SELL'), { slBufferPoints: 1 }, 'XAUUSD');
    expect(setups[0]?.side).toBe('SELL');
  });

  it('live uses the closed H1 on the broker clock, not the candle still open and not UTC', () => {
    const offset = 3 * 3600;
    const utc = (row: PriceBar): PriceBar => ({ ...row, timeUtc: row.time - offset });
    const t0 = 1_700_006_400;
    const red = utc(h1Bar(t0, 2420, 2400, 5));
    const green = utc({ time: t0 + 3600, open: 2401, high: 2412, low: 2400, close: 2410 });
    const m15 = [...m15Series(t0 - 3600, 8, 'SELL'), { time: t0 + 3600, open: 2401, high: 2412, low: 2400, close: 2410 }].map(utc);
    // 30 seconds into the green candle. Read as UTC, its time would still be 3 hours away.
    jest.spyOn(Date, 'now').mockReturnValue((t0 + 3600 - offset + 30) * 1000);
    const live = evaluateGoldScalpingH1Live({
      symbol: 'XAUUSD', params: { slBufferPoints: 1, stopLossPoints: 10 }, goldScalpH1Bars: { h1: [red, green], m15 }, ask: 2410, bid: 2409,
    });
    expect(live).toMatchObject({ signal: 'SELL', alertKey: `GOLD_SCALP_H1:${t0}`, entryPrice: 2401, setupAgeSec: 30 });
    jest.restoreAllMocks();
  });
});
