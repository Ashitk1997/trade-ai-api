import { AlertsService } from './alerts.service';
import { formatMarketBiasTelegram } from './telegram-format';
import { summarizeMarketBias } from '../sentiment/market-bias.util';
import type { FusionDecision, SymbolFusionResult } from '../sentiment/fusion.service';

type Row = Record<string, any>;

function setup() {
  const rows: Row[] = [];
  let decision: FusionDecision = 'BUY';
  const matches = (row: Row, f: Row) =>
    Object.entries(f).every(([k, v]) => {
      if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(row[k]);
      return v === null ? row[k] == null : row[k] === v;
    });
  const update = (row: Row, u: Row) => {
    Object.assign(row, u.$set ?? {});
    for (const k of Object.keys(u.$unset ?? {})) delete row[k];
  };
  const model = {
    findOne: (f: Row) => ({ select: () => ({ lean: async () => rows.find((r) => matches(r, f)) ?? null }) }),
    create: async (doc: Row) => {
      if (rows.some((r) => r.ownerId === doc.ownerId && r.dedupeKey === doc.dedupeKey)) {
        throw Object.assign(new Error('dup'), { code: 11000 });
      }
      const row = { ...doc, _id: `id${rows.length + 1}` };
      rows.push(row);
      return row;
    },
    updateOne: async (f: Row, u: Row) => {
      const row = rows.find((r) => matches(r, f));
      if (row) update(row, u);
    },
    updateMany: async (f: Row, u: Row) => rows.filter((r) => matches(r, f)).forEach((r) => update(r, u)),
  };
  const result = () =>
    ({ symbol: 'BTCUSD', timeframe: '15m', decision, finalScore: 8, newsItems: [], pulseSummary: '', entry: 100, sl: 90 }) as unknown as SymbolFusionResult;
  const mt5 = jest.fn();
  const service = new AlertsService(
    model as never,
    { evaluateMarket: async () => ({ symbols: [result()], marketPulse: '', bias: {} }) } as never,
    {} as never,
    { getOrCreate: async () => ({ pushEnabled: false, telegramEnabled: false }), symbolView: async () => ({ visible: () => true, enabled: [] }) } as never,
    {} as never,
    { get: () => undefined } as never,
    {} as never,
    { maybeExecuteNewAlert: mt5 } as never,
  );
  const scan = async (d: FusionDecision, minute: number) => {
    decision = d;
    jest.setSystemTime(new Date(Date.UTC(2026, 0, 5, 0, minute)));
    return (await service.runPipelineForOwner('owner')).created;
  };
  return { rows, mt5, scan };
}

describe('Fusion signal that leaves and returns', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('does not repeat a signal that stays on', async () => {
    const { scan, mt5 } = setup();
    expect(await scan('BUY', 0)).toBe(1);
    expect(await scan('BUY', 60)).toBe(0);
    expect(mt5).toHaveBeenCalledTimes(1);
  });

  it('treats a gap shorter than one candle as the same signal', async () => {
    const { scan, rows } = setup();
    await scan('BUY', 0);
    await scan('WAIT', 3);
    expect(await scan('BUY', 6)).toBe(0);
    expect(rows[0].signalEndedAt).toBeUndefined();
    await scan('WAIT', 17);
    expect(await scan('BUY', 20)).toBe(0); // gaps are not added up
  });

  it('creates a new alert and trade after a full candle away, keeping the old one', async () => {
    const { scan, rows, mt5 } = setup();
    await scan('BUY', 0);
    await scan('WAIT', 3);
    await scan('WAIT', 9);
    expect(await scan('BUY', 18)).toBe(1);
    expect(mt5.mock.calls.map((c) => c[1])).toEqual(['id1', 'id2']);
    expect(rows[0]).toMatchObject({ dedupeKey: 'BTCUSD:15m:BUY:id1', entry: 100 });
    expect(rows[0].archivedAt).toBeInstanceOf(Date);
    expect(rows[1].dedupeKey).toBe('BTCUSD:15m:BUY');
  });

  it('creates a new alert when the signal returns from the opposite side', async () => {
    const { scan } = setup();
    await scan('BUY', 0);
    expect(await scan('SELL', 3)).toBe(1);
    expect(await scan('BUY', 18)).toBe(1);
  });
});

describe('market guide message', () => {
  it('names the active signals and does not call them new', () => {
    const row = (symbol: string, timeframe: string, decision: FusionDecision, finalScore: number) =>
      ({ symbol, timeframe, decision, finalScore, pulseSummary: '' }) as SymbolFusionResult;
    const text = formatMarketBiasTelegram(
      summarizeMarketBias({
        evaluatedAt: '',
        marketPulse: '',
        symbols: [row('XAUUSD', '1h', 'BUY', 7.8), row('XAGUSD', '1h', 'BUY', 7.2), row('BTCUSD', '15m', 'WAIT', 4.2)],
      }),
    );
    expect(text).toContain('🟢 BUY चालू: XAUUSD 1h (7.8), XAGUSD 1h (7.2)');
    expect(text).not.toContain('SELL चालू');
    expect(text).not.toContain('नवीन alert आहे');
  });
});
