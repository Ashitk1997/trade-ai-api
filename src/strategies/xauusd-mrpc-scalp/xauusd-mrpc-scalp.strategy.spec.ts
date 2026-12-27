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

  /** The same made-up rising market every time: 260 days of 5-minute candles, and the larger ones made from them. */
  function risingMarket() {
    let seed = 1;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let price = 3000;
    const small = Array.from({ length: 75_000 }, (_, i): PriceBar => {
      const open = price;
      price += (random() - 0.48) * 3;
      return {
        time: 1_735_689_600 + i * 300, open, close: price,
        high: Math.max(open, price) + random() * 0.4, low: Math.min(open, price) - random() * 0.4,
      };
    });
    const group = (periodSec: number) => {
      const out: PriceBar[] = [];
      for (const bar of small) {
        const time = bar.time - (bar.time % periodSec);
        const last = out[out.length - 1];
        if (last?.time === time) {
          last.high = Math.max(last.high, bar.high);
          last.low = Math.min(last.low, bar.low);
          last.close = bar.close;
        } else out.push({ ...bar, time });
      }
      return out;
    };
    return { d1: group(86_400), h4: group(14_400), h1: group(3_600), m15: group(900), m5: small.slice(-1000), m1: [] };
  }
  const rising = risingMarket();

  it('finds trades in past candles, entered at the open after the signal candle', () => {
    const setups = scanXauusdMrpcScalpSetups(rising, {}, 'XAUUSD', 0.35);
    expect(setups.length).toBeGreaterThan(0);
    for (const setup of setups) {
      expect(setup.side).toBe('BUY');
      expect(setup.entryTime).toBe(setup.signalTime + 300);
    }
  });

  it('does not look at larger candles that were still open at the signal', () => {
    const setups = scanXauusdMrpcScalpSetups(rising, {}, 'XAUUSD', 0.35);
    const { signalTime } = setups[Math.floor(setups.length / 2)];
    const closedAt = signalTime + 300;
    const changed = (bars: PriceBar[], periodSec: number) =>
      bars.map((bar) => (bar.time + periodSec > closedAt ? { ...bar, high: 9000, low: 1, close: 1 } : bar));
    const later = { ...rising, d1: changed(rising.d1, 86_400), h4: changed(rising.h4, 14_400), h1: changed(rising.h1, 3_600), m15: changed(rising.m15, 900) };
    const same = scanXauusdMrpcScalpSetups(later, {}, 'XAUUSD', 0.35).filter((setup) => setup.signalTime <= signalTime);
    expect(same).toEqual(setups.filter((setup) => setup.signalTime <= signalTime));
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