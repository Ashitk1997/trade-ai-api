import { getStrategyDefinition } from '../strategy-catalog';
import { analyzeXauusdMrpcSwing, scanXauusdMrpcSwingSetups } from './xauusd-mrpc-swing.strategy';
import { XAUUSD_MRPC_PERIOD_SEC } from '../xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';
import { PriceBar } from '../strategy.types';

function synthBars(count: number, periodSec: number, start: number, step: number): PriceBar[] {
  const out: PriceBar[] = [];
  let px = start;
  const t0 = 1_700_000_000;
  for (let i = 0; i < count; i++) {
    const o = px;
    px += step;
    const c = px;
    out.push({
      time: t0 + i * periodSec,
      open: o,
      high: Math.max(o, c) + step * 0.2,
      low: Math.min(o, c) - step * 0.2,
      close: c,
    });
  }
  return out;
}

describe('XAUUSD MRPC Swing', () => {
  it('is listed in the visible catalog', () => {
    const def = getStrategyDefinition('XAUUSD_MRPC_SWING');
    expect(def?.name).toContain('Swing');
    expect(def?.defaults.takeProfitPoints).toBeGreaterThan(20);
    const h4 = getStrategyDefinition('XAUUSD_MRPC_SWING_H4');
    expect(h4?.name).toContain('H4');
  });

  it('returns NO_TRADE when history is thin', () => {
    const h1 = synthBars(10, XAUUSD_MRPC_PERIOD_SEC.H1, 2650, 0.4);
    const result = analyzeXauusdMrpcSwing({
      symbol: 'XAUUSD',
      bars: {
        d1: synthBars(10, XAUUSD_MRPC_PERIOD_SEC.D1, 2600, 2),
        h4: synthBars(10, XAUUSD_MRPC_PERIOD_SEC.H4, 2620, 0.8),
        h1,
        m15: [],
        m5: [],
        m1: [],
      },
      bid: 2649.5,
      ask: 2650.2,
    });
    expect(result.signal).toBe('NO_TRADE');
  });

  it('scan on trending synthetic history (diagnostic)', () => {
    const bars = {
      d1: synthBars(250, XAUUSD_MRPC_PERIOD_SEC.D1, 2600, 3),
      h4: synthBars(400, XAUUSD_MRPC_PERIOD_SEC.H4, 2620, 0.9),
      h1: synthBars(500, XAUUSD_MRPC_PERIOD_SEC.H1, 2640, 0.35),
      m15: synthBars(400, XAUUSD_MRPC_PERIOD_SEC.M15, 2645, 0.12),
      m5: synthBars(400, XAUUSD_MRPC_PERIOD_SEC.M5, 2650, 0.04),
      m1: synthBars(400, XAUUSD_MRPC_PERIOD_SEC.M1, 2650, 0.01),
    };
    const setups = scanXauusdMrpcSwingSetups(bars, {}, 'XAUUSD', 0.35);
    expect(setups.length).toBeGreaterThan(0);
    const h4Setups = scanXauusdMrpcSwingSetups(bars, {}, 'XAUUSD', 0.35, undefined, 'H4');
    expect(h4Setups.length).toBeGreaterThan(0);
  });

  it.each(['H1', 'H4'] as const)('does not look at candles that were still open at the %s signal', (entryTf) => {
    const { D1, H4, H1, M15 } = XAUUSD_MRPC_PERIOD_SEC;
    // All frames end at the same moment, as real history does.
    const end = 1_700_006_400;
    const until = (count: number, sec: number, step: number) =>
      synthBars(count, sec, 2600, step).map((bar, i) => ({ ...bar, time: end - (count - i) * sec }));
    const bars = { d1: until(250, D1, 3), h4: until(300, H4, 0.9), h1: until(400, H1, 0.35), m15: until(400, M15, 0.12), m5: [], m1: [] };
    const scan = (set: typeof bars) => scanXauusdMrpcSwingSetups(set, {}, 'XAUUSD', 0.35, undefined, entryTf);
    const all = scan(bars);
    const { signalTime, entryTime } = all[all.length - 5];
    const changed = (rows: PriceBar[], sec: number) =>
      rows.map((bar) => (bar.time + sec > entryTime ? { ...bar, high: 9000, low: 1, close: 1 } : bar));
    const later = { ...bars, d1: changed(bars.d1, D1), h4: changed(bars.h4, H4), h1: changed(bars.h1, H1), m15: changed(bars.m15, M15) };
    const upTo = (rows: typeof all) => rows.filter((row) => row.signalTime <= signalTime);
    expect(upTo(scan(later))).toEqual(upTo(all));
  });
});