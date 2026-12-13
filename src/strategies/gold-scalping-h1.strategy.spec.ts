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

  it('live forming green H1 buys at market (not prior closed red)', () => {
    const prevRed = h1Bar(1_700_000_000, 2420, 2400, 5);
    const formingT = 1_700_000_000 + SMC_PERIOD_SEC.H1;
    const forming = { time: formingT, open: 2395, high: 2396, low: 2390, close: 2396 };
    const nowSec = formingT + 600;
    jest.spyOn(Date, 'now').mockReturnValue(nowSec * 1000);
    const live = evaluateGoldScalpingH1Live({
      symbol: 'XAUUSD',
      params: { slBufferPoints: 1, stopLossPoints: 10 },
      goldScalpH1Bars: {
        h1: [prevRed, forming],
        m15: m15Series(formingT, 8, 'BUY'),
      },
      ask: 2410,
      bid: 2409,
    });
    expect(live.signal).toBe('BUY');
    expect(live.alertKey).toContain(':forming:');
    jest.restoreAllMocks();
  });
});