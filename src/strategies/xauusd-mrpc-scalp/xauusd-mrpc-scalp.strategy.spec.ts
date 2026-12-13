import {
  analyzeXauusdMrpcScalp,
  m5WithLiveFormingBar,
  resolveLiveM5TradeSide,
  scanXauusdMrpcScalpSetups,
} from './xauusd-mrpc-scalp.strategy';
import { XAUUSD_MRPC_PERIOD_SEC } from './xauusd-mrpc-scalp.types';
import { PriceBar } from '../strategy.types';

function synthBars(count: number, periodSec: number, startPrice: number, drift: number): PriceBar[] {
  const out: PriceBar[] = [];
  let t = 1_700_000_000;
  let px = startPrice;
  for (let i = 0; i < count; i += 1) {
    const open = px;
    px += drift + (i % 7 === 0 ? -1.2 : 0.25);
    const close = px;
    const high = Math.max(open, close) + 0.4;
    const low = Math.min(open, close) - 0.4;
    out.push({ time: t, open, high, low, close });
    t += periodSec;
  }
  return out;
}

describe('XAUUSD MRPC scalping engine', () => {
  const m5 = synthBars(120, XAUUSD_MRPC_PERIOD_SEC.M5, 2650, 0.2);
  const bars = {
    d1: synthBars(60, XAUUSD_MRPC_PERIOD_SEC.D1, 2600, 2),
    h4: synthBars(100, XAUUSD_MRPC_PERIOD_SEC.H4, 2620, 0.8),
    h1: synthBars(120, XAUUSD_MRPC_PERIOD_SEC.H1, 2630, 0.4),
    m15: synthBars(120, XAUUSD_MRPC_PERIOD_SEC.M15, 2640, 0.15),
    m5,
    m1: synthBars(120, XAUUSD_MRPC_PERIOD_SEC.M1, 2650, 0.05),
  };

  it('returns NO_TRADE when spread is too wide', () => {
    const result = analyzeXauusdMrpcScalp({
      symbol: 'XAUUSD',
      bars,
      bid: 2650,
      ask: 2652,
      newsStatus: 'CLEAR',
    });
    expect(result.signal).toBe('NO_TRADE');
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('scans historical setups without throwing', () => {
    const setups = scanXauusdMrpcScalpSetups(bars, {}, 'XAUUSD', 0.35);
    expect(Array.isArray(setups)).toBe(true);
  });

  it('live M5 side uses forming candle (not only last closed bar)', () => {
    const period = XAUUSD_MRPC_PERIOD_SEC.M5;
    const bearishClosed: PriceBar = {
      time: 1_700_000_000,
      open: 2652,
      high: 2652.5,
      low: 2648,
      close: 2648.5,
    };
    const history = synthBars(80, period, 2640, -0.15);
    history[history.length - 1] = bearishClosed;
    const formingStart = bearishClosed.time + period;
    const bid = 2654;
    const ask = 2654.2;
    const live = m5WithLiveFormingBar(history, bid, ask, formingStart + 60);
    expect(live.length).toBe(history.length + 1);
    expect(live.at(-1)!.close).toBeCloseTo((bid + ask) / 2, 5);
    const sideClosedOnly = resolveLiveM5TradeSide(history, bid, ask, formingStart - 1);
    const sideWithLive = resolveLiveM5TradeSide(history, bid, ask, formingStart + 60);
    expect(sideWithLive).toBe('BUY');
    if (sideClosedOnly === 'SELL') {
      expect(sideWithLive).not.toBe(sideClosedOnly);
    }
  });
});