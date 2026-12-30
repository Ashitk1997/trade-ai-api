import { MetaRpcUnknownOutcomeError } from '../brokers/metarpc.types';
import { d1, day, flatBars, M15, MON, TUE, Ohlc } from './core/__fixtures__/candles';
import { LSF_DEFAULT_SETTINGS, runLsfEngine } from './core';
import { runPdLimitCycle, PdLimitRunnerDeps } from './pd-limit-order.runner';
import {
  limitPriceValid,
  normalizeVolume,
  pdLimitComment,
  PdLimitOrderRecord,
  planPdLimitActions,
  syncLiveRecordsWithBroker,
} from './pd-limit-orders';

const HEAD: Ohlc[] = [
  [2025, 2028, 2022, 2024],
  [2010, 2012, 1995, 2005],
  [2006, 2014, 2004, 2013],
  [2016, 2022, 2015, 2021],
];
const DAILY = [d1(MON, 2050, 2000)];

/** Tuesday with a pending BUY limit 2015 created at the close of b3, price still above it after `count` candles. */
function pendingBars(count: number) {
  return [...flatBars(MON, 92, 2025), ...day(TUE, HEAD, 2030, 4 + count)];
}

function engineFor(bars = pendingBars(2), settings = {}) {
  return runLsfEngine({ symbol: 'XAUUSD', bars, d1: DAILY, settings: { ...LSF_DEFAULT_SETTINGS, takeProfitRewardMultiple: 0, breakEvenAtR: 0, exitTarget: 1, fibTargets: [0], fibAnchor: 'PD', ...settings } });
}

function record(overrides: Partial<PdLimitOrderRecord> = {}): PdLimitOrderRecord {
  return {
    signalId: 'FVG:XAUUSD:BULLISH:x:0',
    side: 'BUY',
    dayKey: '2026-01-06',
    entry: 2015,
    stopLoss: 2012,
    takeProfit: 2050,
    volume: 0.01,
    mode: 'LIVE',
    status: 'PENDING',
    comment: 'LSF-B-1-0',
    ticket: 77,
    createdAt: 0,
    expiresAt: Number.MAX_SAFE_INTEGER,
    updatedAt: 0,
    ...overrides,
  };
}

describe('limit order planning', () => {
  it('places a pending engine signal exactly once', () => {
    const engine = engineFor();
    const first = planPdLimitActions({ engine, records: [], nowSec: 0, mode: 'LIVE', periodSec: M15, expiryCandles: 30 });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ kind: 'PLACE', mode: 'LIVE' });
    const signalId = engine.signals[0].signalId;
    const again = planPdLimitActions({ engine, records: [record({ signalId })], nowSec: 0, mode: 'LIVE', periodSec: M15, expiryCandles: 30 });
    expect(again).toHaveLength(0);
  });

  it('cancels the broker order when the engine expires the setup or the deadline passes', () => {
    const expired = engineFor(pendingBars(31));
    const signalId = expired.signals[0].signalId;
    expect(planPdLimitActions({ engine: expired, records: [record({ signalId })], nowSec: 0, mode: 'LIVE', periodSec: M15, expiryCandles: 30 }))
      .toEqual([{ kind: 'CANCEL', signalId, status: 'EXPIRED', reason: 'no fill within 30 candles' }]);
    const engine = engineFor();
    const late = record({ signalId: engine.signals[0].signalId, expiresAt: 10 });
    expect(planPdLimitActions({ engine, records: [late], nowSec: 11, mode: 'LIVE', periodSec: M15, expiryCandles: 30 })[0])
      .toMatchObject({ kind: 'CANCEL', status: 'EXPIRED' });
  });

  it('paper records follow the simulated fill and exit', () => {
    const bars = [...flatBars(MON, 92, 2025), ...day(TUE, [...HEAD, [2016, 2017, 2014, 2016], [2030, 2051, 2029, 2049]], 2049, 8)];
    const engine = engineFor(bars);
    const signalId = engine.signals[0].signalId;
    const actions = planPdLimitActions({ engine, records: [record({ signalId, mode: 'PAPER', ticket: undefined })], nowSec: 0, mode: 'PAPER', periodSec: M15, expiryCandles: 30 });
    expect(actions.map((a) => (a.kind === 'UPDATE' ? a.patch : a))).toEqual([
      { status: 'FILLED', fillPrice: 2015 },
      { status: 'FILLED', fillPrice: 2015, exit: 'TP', exitPrice: 2050, points: 35 },
    ]);
  });

  it('syncs broker state: gone from pending → filled (position) or cancelled', () => {
    const engine = engineFor();
    const filled = record({ ticket: 1 });
    const removed = record({ ticket: 2, signalId: 'other' });
    syncLiveRecordsWithBroker([filled, removed], { pendingTickets: new Set(), positionTickets: new Set([1]) }, engine, 5);
    expect(filled.status).toBe('FILLED');
    expect(removed).toMatchObject({ status: 'CANCELLED', reason: 'removed at the broker' });
  });

  it('validates lots, limit side and comment length', () => {
    expect(normalizeVolume(0.037, { volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01 })).toBe(0.03);
    expect(normalizeVolume(0.001, { volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01 })).toBe(0.01);
    expect(limitPriceValid('BUY', 2015, { bid: 2016, ask: 2016.3 })).toBe(true);
    expect(limitPriceValid('BUY', 2015, { bid: 2014.8, ask: 2015 })).toBe(false);
    expect(limitPriceValid('SELL', 2042, { bid: 2041, ask: 2041.3 })).toBe(true);
    expect(pdLimitComment({ side: 'SELL', createdAt: 1767663000, sequence: 12 }).length).toBeLessThanOrEqual(31);
  });
});

describe('limit order runner (mocked broker)', () => {
  const bars = pendingBars(2);
  const nowSec = TUE + 6 * M15 + 10;

  function deps(overrides: Partial<Record<string, jest.Mock>> = {}) {
    const mocks = {
      placeOrder: jest.fn().mockResolvedValue({ execution: { returnedCode: 10009, order: 555 } }),
      cancelOrCloseByTicket: jest.fn().mockResolvedValue({}),
      lookupOrderByComment: jest.fn().mockResolvedValue({ status: 'not_found' }),
      priceHistory: jest.fn((_p: string, _t: string, q: { timeframe: number }) => Promise.resolve(q.timeframe === 15 ? bars : DAILY)),
      listPendingOrders: jest.fn().mockResolvedValue([]),
      listPositions: jest.fn().mockResolvedValue([]),
      accountSummary: jest.fn().mockResolvedValue({ marginMode: 'HEDGING', freeMargin: 1000 }),
      symbolSpecification: jest.fn().mockResolvedValue({ volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01 }),
      invalidateTerminalPositionReads: jest.fn(),
      ...overrides,
    };
    const value = {
      brokerAccounts: mocks,
      connections: mocks,
    } as unknown as PdLimitRunnerDeps;
    return { mocks, value };
  }

  function context(records: PdLimitOrderRecord[], live = true) {
    const order: string[] = [];
    return {
      order,
      ctx: {
        ownerId: 'o',
        accountId: 'a',
        symbol: 'XAUUSD',
        volume: 0.02,
        params: { takeProfitR: 0, breakEvenAtR: 0, exitTarget: 1, tp1Fib: 0, fibAnchorPd: 1 },
        records,
        account: { platform: 'MT5', terminalId: 't', liveTradingEnabled: live, tradingMode: live ? 'LIVE' : 'PAPER_TRADING' } as never,
        tick: { bid: 2030, ask: 2030.3 },
        persist: jest.fn(async () => { order.push('persist'); }),
        log: jest.fn(),
        nowSec,
      },
    };
  }

  it('saves the order record before sending a BUY_LIMIT, and never sends it twice', async () => {
    const { mocks, value } = deps();
    const { ctx, order } = context([]);
    mocks.placeOrder.mockImplementation(async () => {
      order.push('send');
      return { execution: { returnedCode: 10009, order: 555 } };
    });
    const first = await runPdLimitCycle(value, ctx);
    expect(order).toEqual(['persist', 'send']);
    expect(mocks.placeOrder).toHaveBeenCalledWith('o', 'a', expect.objectContaining({
      orderType: 'BUY_LIMIT', price: 2015, stopLoss: 2012, takeProfit: 2050, volume: 0.02,
    }));
    expect(first.records[0]).toMatchObject({ status: 'PENDING', ticket: 555, mode: 'LIVE' });

    mocks.listPendingOrders.mockResolvedValue([{ ticket: 555, symbol: 'XAUUSD', side: 'BUY' }]);
    await runPdLimitCycle(value, { ...context(first.records).ctx });
    expect(mocks.placeOrder).toHaveBeenCalledTimes(1);
  });

  it('strategy switched off: sends no limit and cancels the one that waits', async () => {
    const { mocks, value } = deps();
    const none = await runPdLimitCycle(value, { ...context([]).ctx, allowEntries: false });
    expect(mocks.placeOrder).not.toHaveBeenCalled();
    expect(none.records).toEqual([]);

    const first = await runPdLimitCycle(value, context([]).ctx);
    mocks.listPendingOrders.mockResolvedValue([{ ticket: 555, symbol: 'XAUUSD', side: 'BUY' }]);
    const off = await runPdLimitCycle(value, { ...context(first.records).ctx, allowEntries: false });
    expect(mocks.cancelOrCloseByTicket).toHaveBeenCalledWith('o', 'a', 555);
    expect(off.records[0]).toMatchObject({ status: 'CANCELLED', reason: 'strategy switched off' });
    expect(mocks.placeOrder).toHaveBeenCalledTimes(1);
  });

  it('marks an unknown send outcome and recovers it by comment instead of re-sending', async () => {
    const { mocks, value } = deps({
      placeOrder: jest.fn().mockRejectedValue(new MetaRpcUnknownOutcomeError('timeout')),
    });
    const first = await runPdLimitCycle(value, context([]).ctx);
    expect(first.records[0].status).toBe('UNKNOWN');
    mocks.lookupOrderByComment.mockResolvedValue({ status: 'found', ticket: 901, pending: true });
    mocks.listPendingOrders.mockResolvedValue([{ ticket: 901, symbol: 'XAUUSD', side: 'BUY' }]);
    const second = await runPdLimitCycle(value, context(first.records).ctx);
    expect(second.records[0]).toMatchObject({ status: 'PENDING', ticket: 901 });
    expect(mocks.placeOrder).toHaveBeenCalledTimes(1);
  });

  it('skips the order on a netting account with an opposite position', async () => {
    const { mocks, value } = deps({
      accountSummary: jest.fn().mockResolvedValue({ marginMode: 'NETTING', freeMargin: 1000 }),
      listPositions: jest.fn().mockResolvedValue([{ ticket: 3, symbol: 'XAUUSD', side: 'SELL' }]),
    });
    const result = await runPdLimitCycle(value, context([]).ctx);
    expect(mocks.placeOrder).not.toHaveBeenCalled();
    expect(result.records).toHaveLength(0);
  });

  it('moves the broker SL to entry once the engine reaches break-even, only once', async () => {
    const beBars = [...flatBars(MON, 92, 2025), ...day(TUE, [...HEAD, [2016, 2017, 2014.5, 2016], [2016, 2019, 2016, 2018.5]], 2019, 8)];
    const engine = runLsfEngine({
      symbol: 'XAUUSD', bars: beBars, d1: DAILY,
      settings: { ...LSF_DEFAULT_SETTINGS, takeProfitRewardMultiple: 0, breakEvenAtR: 1 },
    });
    const signalId = engine.signals[0].signalId;
    expect(engine.signals[0].breakEvenAt).toBeDefined();
    const modifyOrder = jest.fn().mockResolvedValue({});
    const { value } = deps({
      modifyOrder,
      priceHistory: jest.fn((_p: string, _t: string, q: { timeframe: number }) => Promise.resolve(q.timeframe === 15 ? beBars : DAILY)),
      listPositions: jest.fn().mockResolvedValue([{ ticket: 555, symbol: 'XAUUSD', side: 'BUY', priceOpen: 2015, stopLoss: 2012 }]),
    });
    const filled = [record({ signalId, status: 'FILLED', ticket: 555 })];
    const base = context(filled).ctx;
    const ctx = { ...base, params: { takeProfitR: 0, breakEvenAtR: 1 }, tick: { bid: 2019, ask: 2019.3 }, nowSec: TUE + 8 * M15 + 10 };
    const first = await runPdLimitCycle(value, ctx);
    expect(modifyOrder).toHaveBeenCalledWith('o', 'a', { ticket: 555, stopLoss: 2015 });
    expect(first.records[0]).toMatchObject({ breakEvenPrice: 2015 });
    await runPdLimitCycle(value, { ...ctx, records: first.records });
    expect(modifyOrder).toHaveBeenCalledTimes(1);
  });

  it.each([[0.02, 1], [0.01, 0]])('SL trail: %f lots at the step, half closes %i time(s), then the SL goes to the entry', async (volume, times) => {
    const params = { takeProfitR: 0, breakEvenAtR: 0, exitTarget: 1, tp1Fib: 0, fibAnchorPd: 1, slTrail: 1 };
    const rows: Ohlc[] = [...HEAD, [2016, 2017, 2014.5, 2016], [2016, 2034, 2016, 2033.5]];
    const stepBars = [...flatBars(MON, 92, 2025), ...day(TUE, rows, 2034, 8)];
    const signal = engineFor(stepBars, { slTrail: true }).signals[0];
    const position = { ticket: 555, symbol: 'XAUUSD', side: 'BUY', volume, priceOpen: 2015, stopLoss: 2012 };
    const closePosition = jest.fn(async (_o: string, _a: string, input: { volume: number }) => { position.volume = Math.round((position.volume - input.volume) * 100) / 100; });
    const modifyOrder = jest.fn().mockResolvedValue({});
    const { value } = deps({
      closePosition, modifyOrder,
      priceHistory: jest.fn((_p: string, _t: string, q: { timeframe: number }) => Promise.resolve(q.timeframe === 1 ? [] : q.timeframe === 15 ? stepBars : DAILY)),
      listPositions: jest.fn(async () => [position]),
    });
    const base = context([record({ signalId: signal.signalId, status: 'FILLED', ticket: 555, volume, stepTarget: 2032.5 })]).ctx;
    const ctx = { ...base, params, tick: { bid: 2033, ask: 2033.3 }, nowSec: TUE + 8 * M15 + 10 };
    const first = await runPdLimitCycle(value, ctx);
    expect(first.records[0]).toMatchObject({ stepDone: true });
    expect(closePosition).toHaveBeenCalledTimes(times);
    if (times) expect(closePosition).toHaveBeenCalledWith('o', 'a', { ticket: 555, volume: 0.01 });
    expect(modifyOrder).toHaveBeenCalledWith('o', 'a', { ticket: 555, stopLoss: 2015 });
    await runPdLimitCycle(value, { ...ctx, records: first.records });
    expect(closePosition).toHaveBeenCalledTimes(times);
  });

  it('paper mode never calls the broker', async () => {
    const { mocks, value } = deps();
    const result = await runPdLimitCycle(value, context([], false).ctx);
    expect(mocks.placeOrder).not.toHaveBeenCalled();
    expect(mocks.listPendingOrders).not.toHaveBeenCalled();
    expect(result.records[0]).toMatchObject({ mode: 'PAPER', status: 'PENDING', entry: 2015 });
  });
});
