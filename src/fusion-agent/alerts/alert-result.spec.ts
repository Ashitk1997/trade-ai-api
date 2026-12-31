import { brokerOffsetMs, fromBrokerTime, toBrokerTime } from '../market-data/broker-clock.util';
import { MarketDataService } from '../market-data/market-data.service';
import { AlertPerformanceService } from './alert-performance.service';
import { alertFilterQuery, alertResult, inQuietHours, parseAlertFilter, summarizePnl } from './alert-result.util';
import { fusionMessageId } from './fusion-mt5.util';

const START = Date.parse('2026-12-15T10:02:00Z');
const bar = (i: number, high: number, low: number) => ({ time: new Date(Date.parse('2026-12-15T10:05:00Z') + i * 300_000), high, low });
const buy = { symbol: 'XAUUSD', side: 'BUY', signalAt: new Date(START), entry: 100, sl: 95, tps: [105, 110, 115] };
const NOW = START + 3 * 3_600_000;

describe('broker clock', () => {
  it('is 2 hours ahead in winter and 3 in US summer time', () => {
    expect(brokerOffsetMs(Date.parse('2026-12-15T10:00:00Z'))).toBe(2 * 3_600_000);
    expect(brokerOffsetMs(Date.parse('2026-10-28T10:00:00Z'))).toBe(3 * 3_600_000);
    expect(brokerOffsetMs(Date.parse('2026-03-09T10:00:00Z'))).toBe(3 * 3_600_000);
    expect(brokerOffsetMs(Date.parse('2026-03-06T10:00:00Z'))).toBe(2 * 3_600_000);
  });

  it('goes to broker time and back', () => {
    for (const at of ['2026-12-15T10:00:00Z', '2026-07-15T21:55:00Z', '2026-10-30T20:55:00Z', '2026-11-01T23:00:00Z']) {
      expect(fromBrokerTime(toBrokerTime(new Date(at)))).toEqual(new Date(at));
    }
  });

  it('candles after a call leave out the two hours before it and come back in UTC', async () => {
    let asked: { time: { $gt: Date } } | undefined;
    const rows = Array.from({ length: 5 }, (_, i) => ({ time: new Date(Date.parse('2026-12-15T12:05:00Z') + i * 300_000) }));
    const chain = { sort: () => chain, limit: () => chain, lean: async () => rows };
    const market = new MarketDataService({} as never, { find: (filter: never) => { asked = filter; return chain; } } as never);
    const got = await market.getCandlesAfterCall('XAUUSD', '5m', new Date(START), 5);
    expect(asked!.time.$gt).toEqual(new Date('2026-12-15T12:02:00Z'));
    expect(got[0].time).toEqual(new Date('2026-12-15T10:05:00Z'));
  });
});

describe('alert result: the highest target before the SL', () => {
  it('TP1 and then the SL is TP1', () => {
    expect(alertResult(buy, [bar(0, 105.2, 99), bar(1, 104, 94)], NOW)).toMatchObject({ status: 'TP1', open: false, points: 4.7, usd: 4.7 });
  });

  it('TP2 and then the SL is TP2; a target after the SL does not count', () => {
    expect(alertResult(buy, [bar(0, 111, 99), bar(1, 104, 94), bar(2, 120, 100)], NOW)).toMatchObject({ status: 'TP2', open: false, usd: 9.7 });
  });

  it('the SL before any target is a loss, also when a target follows', () => {
    expect(alertResult(buy, [bar(0, 101, 94.9), bar(1, 120, 100)], NOW)).toMatchObject({ status: 'SL', open: false, usd: -5.3 });
  });

  it('one candle with both: the SL counts first', () => {
    expect(alertResult(buy, [bar(0, 106, 94)], NOW).status).toBe('SL');
  });

  it('TP3 ends it, TP1 alone keeps running, nothing reached is live', () => {
    expect(alertResult(buy, [bar(0, 116, 99)], NOW)).toMatchObject({ status: 'TP3', open: false });
    expect(alertResult(buy, [bar(0, 106, 99)], NOW)).toMatchObject({ status: 'TP1', open: true, usd: 4.7 });
    expect(alertResult(buy, [bar(0, 101, 99)], NOW)).toEqual({ status: 'LIVE', open: true });
  });

  it('works the other way for SELL', () => {
    const sell = { ...buy, side: 'SELL', sl: 105, tps: [95, 90, 85] };
    expect(alertResult(sell, [bar(0, 101, 89.5), bar(1, 105, 95)], NOW)).toMatchObject({ status: 'TP2', open: false });
    expect(alertResult(sell, [bar(0, 105.1, 99)], NOW).status).toBe('SL');
  });

  it('with the SL trail the trade ends back at the entry', () => {
    expect(alertResult({ ...buy, slTrail: true }, [bar(0, 106, 99), bar(1, 104, 99.9), bar(2, 111, 101)], NOW)).toMatchObject({ status: 'TP1', open: false });
  });

  it('does not use the candle still forming or the one before the signal', () => {
    expect(alertResult(buy, [bar(-1, 120, 90), bar(0, 106, 99)], Date.parse('2026-12-15T10:07:00Z'))).toEqual({ status: 'LIVE', open: true });
  });

  it('without candles near the signal there is no result', () => {
    expect(alertResult(buy, [bar(30, 120, 99)], START + 2 * 86_400_000)).toEqual({ status: 'NO_DATA', open: false });
  });
});

describe('summary and filters', () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 15, hour));

  it('adds up wins, losses, profit factor and the running total', () => {
    expect(summarizePnl([{ at: at(3), usd: -5 }, { at: at(1), usd: 10 }, { at: at(2), usd: 5 }])).toMatchObject({
      trades: 3, wins: 2, losses: 1, winRate: 66.7, netUsd: 10, profitFactor: 3, avgWin: 7.5, avgLoss: -5,
      daily: [{ day: '2026-12-15', trades: 3, net: 10, cumulative: 10 }],
    });
    expect(summarizePnl([{ at: at(20), usd: 2 }, { at: at(1), usd: -5 }]).daily).toEqual([
      { day: '2026-12-15', trades: 1, net: -5, cumulative: -5 },
      { day: '2026-12-16', trades: 1, net: 2, cumulative: -3 },
    ]);
    expect(summarizePnl([])).toMatchObject({ trades: 0, winRate: null, profitFactor: null, netUsd: 0 });
  });

  it('12:00 up to 17:00 IST', () => {
    expect(inQuietHours(new Date('2026-12-15T06:29:00Z'))).toBe(false);
    expect(inQuietHours(new Date('2026-12-15T06:30:00Z'))).toBe(true);
    expect(inQuietHours(new Date('2026-12-15T11:30:00Z'))).toBe(false);
  });

  it('days are IST calendar days, unknown values mean all', () => {
    expect(alertFilterQuery(parseAlertFilter({ days: '7', timeframe: '5m', side: 'buy' }), new Date('2026-12-15T20:00:00Z'))).toEqual({
      createdAt: { $gte: new Date('2026-12-09T18:30:00Z') }, timeframe: '5m', decision: 'BUY',
    });
    expect(alertFilterQuery(parseAlertFilter({ days: 'x', timeframe: '{$ne:1}', side: 'WAIT' }))).toEqual({});
  });
});

describe('performance', () => {
  it('keeps real trades and alert estimates apart, with re-entries, running trades and unknown comments', async () => {
    const id = 'aaaaaaaaaaaaaaaa00000101';
    const owner = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    const rows = [
      { _id: id, createdAt: new Date('2026-12-15T08:00:00Z'), result: { status: 'TP1', open: false, usd: 4.7 }, mt5TradeExecutions: [{ tradeTicket: 11 }] },
      { _id: 'aaaaaaaaaaaaaaaa00000102', createdAt: new Date('2026-12-15T02:00:00Z'), result: { status: 'SL', open: false, usd: -5.3 }, mt5TradeExecutions: [] },
      { _id: 'aaaaaaaaaaaaaaaa00000103', createdAt: new Date('2026-12-15T03:00:00Z') },
    ];
    const accountId = 'cccccccccccccccccccccccc';
    const stored = [
      { ticket: 11, accountId, side: 'BUY', volume: 0.01, status: 'CLOSED', profit: -7, swap: -0.1 },
      { ticket: 12, accountId, side: 'BUY', volume: 0.01, status: 'CLOSED', profit: 1, settledProfit: 3, comment: `TG-re${fusionMessageId(id)}` },
      { ticket: 13, accountId, side: 'BUY', volume: 0.01, status: 'OPEN', profit: 2, comment: `TG-${fusionMessageId(id)}` },
    ];
    const query = (list: unknown[]) => { const q = { select: () => q, sort: () => q, limit: () => q, lean: async () => list }; return q; };
    const alerts = {
      distinct: async () => ['XAUUSD'],
      find: (filter: Record<string, unknown>) => query(filter.ownerId ? rows : []),
      bulkWrite: jest.fn(),
    };
    const writes: unknown[] = [];
    const positions = { find: () => query(stored), bulkWrite: async (ops: unknown[]) => { writes.push(...ops); } };
    const service = new AlertPerformanceService(
      alerts as never, positions as never, {} as never,
      { symbolView: async () => ({ visible: () => true }) } as never,
      { closedTradeProfits: async () => new Map([[11, -7.6]]) } as never,
    );
    const out = await service.performance(owner, {});
    expect(out.mt5).toMatchObject({ trades: 2, wins: 1, losses: 1, netUsd: -4.1, openTrades: 1, openUsd: 2, unsettled: 1 });
    expect(out.alerts).toMatchObject({ trades: 2, netUsd: -0.6, counts: { TP1: 1, SL: 1, LIVE: 1 } });
    // 08:00 UTC = 13:30 IST is left out here.
    expect(out.withoutQuietHours).toMatchObject({ mt5: { trades: 0 }, alerts: { trades: 1, netUsd: -5.3 } });
    await new Promise((done) => setImmediate(done));
    expect(writes).toHaveLength(1);
  });
});
