import { MetaRpcUnknownOutcomeError } from '../brokers/metarpc.types';
import { scanIchimoku } from '../strategies/ichimoku-cloud.strategy';
import type { PriceBar } from '../strategies/strategy.types';
import { IchimokuContext, IchimokuDeps, IchimokuState, runIchimokuCycle } from './ichimoku-auto-trade';

const T0 = Date.parse('2026-01-05T00:00:00Z') / 1000;
const M15 = 900;
const SPREAD = 0.2;
const path = (closes: number[]): PriceBar[] => closes.map((close, i) => {
  const open = closes[i - 1] ?? close;
  return { time: T0 + i * M15, open, high: Math.max(open, close) + 0.5, low: Math.min(open, close) - 0.5, close };
});
const steps = (from: number, count: number, step: number) => Array.from({ length: count }, (_, i) => from + (i + 1) * step);
/** Falls, rises (the spans cross up: BUY), then falls (they cross back: exit and SELL). */
const BARS = path([...steps(300, 100, -1), ...steps(200, 80, 2), ...steps(360, 60, -2)]);
const PARAMS = {};
const buy = scanIchimoku(BARS, PARAMS).trades.find((row) => row.side === 'BUY')!;
const at = BARS.findIndex((bar) => bar.time === buy.time);
const indexOf = (time: number) => BARS.findIndex((bar) => bar.time === time);

/** An MT5 terminal: `now` candles are closed, and its stop is hit by any candle that touches it. */
function terminal(volume = 0.03) {
  const broker = {
    closedBars: 0, positions: [] as Array<{ ticket: number; symbol: string; side: 'BUY' | 'SELL'; volume: number; stopLoss: number; comment: string }>,
    orders: [] as Array<Record<string, unknown>>, closes: [] as number[], journal: [] as Array<Record<string, unknown>>, logs: [] as string[],
    margin: 'HEDGING', saved: [] as string[],
  };
  let state: IchimokuState = {};
  const deps = {
    brokerAccounts: {
      placeOrder: jest.fn(async (_o: string, _a: string, order: { symbol: string; side: 'BUY' | 'SELL'; volume: number; stopLoss: number; comment: string }) => {
        broker.orders.push(order);
        broker.positions.push({ ...order, ticket: 500 + broker.orders.length });
        return { execution: { order: 500 + broker.orders.length, price: order.side === 'BUY' ? tick().ask : tick().bid } };
      }),
      closePosition: jest.fn(async (_o: string, _a: string, input: { ticket: number; volume?: number }) => {
        const row = broker.positions.find((one) => one.ticket === input.ticket)!;
        const lots = input.volume || row.volume;
        broker.closes.push(lots);
        row.volume = Math.round((row.volume - lots) * 100) / 100;
        broker.positions = broker.positions.filter((one) => one.volume > 0);
        return { execution: {} };
      }),
      lookupOrderByComment: jest.fn(async (_o: string, _a: string, { comment }: { comment: string }) => {
        const row = broker.positions.find((one) => one.comment === comment);
        return row ? { status: 'found', ticket: row.ticket, pending: false } : { status: 'not_found' };
      }),
    },
    connections: {
      // The forming candle is always there too.
      priceHistory: jest.fn(async () => BARS.slice(0, broker.closedBars + 1)),
      listPositions: jest.fn(async () => broker.positions),
      accountSummary: jest.fn(async () => ({ marginMode: broker.margin })),
      symbolSpecification: jest.fn(async () => ({ volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01 })),
      invalidateTerminalPositionReads: jest.fn(),
    },
    journal: { recordClose: jest.fn(async (row: Record<string, unknown>) => { broker.journal.push(row); }) },
  };
  const tick = () => {
    const bid = BARS[broker.closedBars - 1].close;
    return { bid, ask: bid + SPREAD };
  };
  /** One pass, `late` seconds after candle `closedBars - 1` closed. */
  const pass = async (closedBars: number, more: Partial<IchimokuContext> = {}, late = 10) => {
    broker.closedBars = closedBars;
    const last = BARS[closedBars - 1];
    broker.positions = broker.positions.filter((row) => row.symbol !== 'XAUUSD' || row.comment === 'other'
      || last.time <= buy.time || (row.side === 'BUY' ? last.low > row.stopLoss : last.high < row.stopLoss));
    const result = await runIchimokuCycle(deps as unknown as IchimokuDeps, {
      ownerId: 'o', accountId: 'a', account: { platform: 'MT5', terminalId: 't' } as never, symbol: 'XAUUSD', timeframe: 15, volume, slippage: 30,
      params: PARAMS, state, allowEntries: true, tick: async () => tick(),
      persist: async (next) => { broker.saved.push(next.trade?.status ?? 'none'); state = structuredClone(next); },
      log: (kind, message) => broker.logs.push(`${kind} ${message}`),
      nowSec: last.time + M15 + late, ...more,
    });
    state = structuredClone(result.state);
    return result;
  };
  return { broker, deps, pass, state: () => state, setState: (next: IchimokuState) => { state = next; } };
}

describe('Ichimoku Cloud auto trade on MT5', () => {
  it('trades exactly what the backtest finds: same entries and exits, and turns round on the same candle', async () => {
    const run = terminal();
    const ended: number[] = [];
    for (let i = 60; i < BARS.length; i += 1) {
      const before = run.state().trade?.ticket;
      await run.pass(i + 1);
      if (before && run.state().trade?.ticket !== before) ended.push(BARS[i].time);
      await run.pass(i + 1, {}, 55); // a second pass on the same candle does nothing
    }
    const expected = scanIchimoku(BARS, PARAMS).trades;
    const which = expected.findIndex((trade) => trade.time === buy.time);
    expect(expected[which + 1]).toMatchObject({ side: 'SELL', time: buy.exitTime });
    expect(run.broker.orders.map((order) => order.comment)).toEqual(expected.map((trade) => `TAI-ICH-${trade.time}-${trade.side[0]}`));
    expect(run.broker.orders[which]).toMatchObject({ symbol: 'XAUUSD', volume: 0.03 });
    expect(run.broker.orders[which].stopLoss).toBeCloseTo(buy.stopLoss, 2);
    expect(run.broker.orders[which].takeProfit).toBeUndefined();
    expect(ended).toEqual(expected.filter((trade) => !trade.open).map((trade) => trade.exitTime));
    const row = run.broker.journal.find((one) => one.ticket === 501 + which)!;
    expect(row).toMatchObject({ volume: 0.03, exitReason: 'OTHER', strategyId: 'ICHIMOKU_CLOUD' });
    expect(row.exitPrice).toBeCloseTo(buy.exitPrice, 2);
  });

  it('starts from the next candle, and does not enter late', async () => {
    const started = terminal();
    await started.pass(at + 1);
    await started.pass(at + 1, {}, 60);
    expect(started.broker.orders).toHaveLength(0);
    const late = terminal();
    await late.pass(at);
    expect((await late.pass(at + 1, {}, 600)).note).toMatch(/candle closed 10 minutes ago/);
    expect(late.broker.orders).toHaveLength(0);
  });

  const enter = async (volume?: number) => {
    const run = terminal(volume);
    await run.pass(at);
    await run.pass(at + 1);
    expect(run.broker.orders).toHaveLength(1);
    return run;
  };
  const cloud = indexOf(buy.exitTime);

  it('saves the trade before the order is sent, and never sends an unconfirmed one again', async () => {
    const run = terminal();
    await run.pass(at);
    run.deps.brokerAccounts.placeOrder.mockImplementationOnce(async (_o, _a, order) => {
      expect(run.broker.saved).toEqual(['SENDING']);
      run.broker.orders.push(order);
      run.broker.positions.push({ ...order, ticket: 900 });
      throw new MetaRpcUnknownOutcomeError('/OrderSend');
    });
    await run.pass(at + 1);
    expect(run.state().trade).toMatchObject({ status: 'UNKNOWN' });
    await run.pass(at + 1, {}, 55);
    expect(run.state().trade).toMatchObject({ status: 'OPEN', ticket: 900 });
    expect(run.broker.orders).toHaveLength(1);
    // Never found: given up after 15 minutes, without a second order.
    const lost = terminal();
    await lost.pass(at);
    lost.deps.brokerAccounts.placeOrder.mockRejectedValueOnce(new MetaRpcUnknownOutcomeError('/OrderSend'));
    await lost.pass(at + 1);
    await lost.pass(at + 3);
    expect(lost.state().trade).toBeUndefined();
    expect(lost.deps.brokerAccounts.placeOrder).toHaveBeenCalledTimes(1);
  });

  it('drops a refused order', async () => {
    const run = terminal();
    await run.pass(at);
    run.deps.brokerAccounts.placeOrder.mockRejectedValueOnce(new Error('No money'));
    await run.pass(at + 1);
    expect(run.state()).toMatchObject({ entriesToday: 0 });
    expect(run.state().trade).toBeUndefined();
    expect(run.broker.logs.at(-1)).toMatch(/ERROR BUY 0.03 XAUUSD was not placed: No money/);
  });

  it('a refused close is tried again, and only then the opposite trade opens, on the same candle', async () => {
    const run = await enter();
    run.deps.brokerAccounts.closePosition.mockRejectedValueOnce(new Error('Requote'));
    expect((await run.pass(cloud + 1)).note).toMatch(/SELL setup waits/);
    expect(run.broker.closes).toEqual([]);
    expect(run.broker.orders).toHaveLength(1);
    await run.pass(cloud + 1, {}, 55);
    expect(run.broker.closes).toEqual([0.03]);
    expect(run.broker.orders.map((order) => order.side)).toEqual(['BUY', 'SELL']);
    expect(run.broker.positions).toHaveLength(1);
  });

  it('a close without an answer is checked first, so it is never closed twice', async () => {
    const run = await enter();
    const close = run.deps.brokerAccounts.closePosition.getMockImplementation()!;
    run.deps.brokerAccounts.closePosition.mockImplementationOnce(async (...args) => {
      await close(...args);
      throw new MetaRpcUnknownOutcomeError('/OrderClose');
    });
    for (const late of [10, 30, 55]) await run.pass(cloud + 1, {}, late);
    expect(run.broker.closes).toEqual([0.03]);
    expect(run.broker.orders.map((order) => order.side)).toEqual(['BUY', 'SELL']);
  });

  it('lots closed by hand count as sold: only the rest is closed', async () => {
    const run = await enter();
    run.broker.positions[0].volume = 0.02;
    await run.pass(cloud);
    expect(run.broker.closes).toEqual([]);
    await run.pass(cloud + 1);
    expect(run.broker.closes).toEqual([0.02]);
  });

  it('a position closed by the broker stop is written down once, after a second look', async () => {
    const run = await enter();
    const kept = run.broker.positions;
    run.broker.positions = [];
    await run.pass(at + 2);
    expect(run.state().trade).toMatchObject({ missing: 1 });
    run.broker.positions = kept; // the terminal had only answered empty
    await run.pass(at + 2, {}, 55);
    expect(run.state().trade?.missing).toBeUndefined();
    run.broker.positions = [];
    const stop = Number(run.broker.orders[0].stopLoss);
    const tick = async () => ({ bid: stop - 1, ask: stop - 0.8 });
    await run.pass(at + 3, { tick });
    await run.pass(at + 3, { tick }, 55);
    expect(run.state().trade).toBeUndefined();
    expect(run.broker.journal).toEqual([expect.objectContaining({ exitReason: 'SL', exitPrice: stop })]);
  });

  it('after a stop or a change of symbol the open trade still ends by its own rules, and none is opened', async () => {
    const run = await enter();
    const other = { allowEntries: false, symbol: 'EURUSD', timeframe: 60, params: {} };
    for (const i of [cloud - 1, cloud]) await run.pass(i + 1, other);
    expect(run.broker.closes).toEqual([0.03]);
    expect(run.deps.connections.priceHistory).toHaveBeenLastCalledWith('MT5', 't', expect.objectContaining({ symbol: 'XAUUSD', timeframe: 15 }));
    for (let i = cloud + 1; i < BARS.length; i += 1) await run.pass(i + 1, { allowEntries: false });
    expect(run.broker.orders).toHaveLength(1);
  });

  it('keeps the chosen side and the daily limit, and stays out of a merged (netting) position', async () => {
    const sells = terminal();
    await sells.pass(at, { params: { ...PARAMS, tradeSide: 2 } });
    await sells.pass(at + 1, { params: { ...PARAMS, tradeSide: 2 } });
    expect(sells.broker.orders).toHaveLength(0);
    const limited = terminal();
    await limited.pass(at);
    limited.setState({ ...limited.state(), day: Math.floor(buy.time / 86_400), entriesToday: 1 });
    expect((await limited.pass(at + 1, { params: { ...PARAMS, maxTradesPerDay: 1 } })).note).toMatch(/already taken today/);
    const netting = terminal();
    netting.broker.margin = 'NETTING';
    netting.broker.positions = [{ ticket: 7, symbol: 'XAUUSD', side: 'BUY', volume: 1, stopLoss: 0, comment: 'other' }];
    await netting.pass(at);
    expect((await netting.pass(at + 1)).note).toMatch(/no hedging/);
    expect(netting.broker.orders).toHaveLength(0);
  });

  describe('SL trail', () => {
    const params = { slTrail: 1 };
    const enterWith = async (volume: number) => {
      const run = terminal(volume);
      const modify = jest.fn(async (_o: string, _a: string, change: { ticket: number; stopLoss?: number }) => {
        run.broker.positions.find((row) => row.ticket === change.ticket)!.stopLoss = change.stopLoss!;
        return {};
      });
      Object.assign(run.deps.brokerAccounts, { modifyOrder: modify });
      await run.pass(at, { params });
      await run.pass(at + 1, { params });
      return { run, modify };
    };
    /** The first candle whose high is 1R beyond the entry. */
    const entry = buy.entry;
    const stepIndex = BARS.findIndex((bar) => bar.time > buy.time && bar.high >= entry + SPREAD + (entry + SPREAD - buy.stopLoss));

    it.each([[0.02, [0.01]], [0.01, []]])('%f lots at 1R: closes %j and moves the SL to the entry, once', async (volume, closes) => {
      const { run, modify } = await enterWith(volume);
      expect(run.state().trade).toMatchObject({ stepTarget: expect.any(Number) });
      expect(stepIndex).toBeGreaterThan(at);
      for (let i = at + 1; i <= stepIndex + 1; i += 1) await run.pass(i + 1, { params });
      expect(run.broker.closes).toEqual(closes);
      expect(modify).toHaveBeenCalledTimes(1);
      expect(run.broker.positions[0].stopLoss).toBeCloseTo(run.state().trade!.entry, 2);
      await run.pass(stepIndex + 3, { params });
      expect(run.broker.closes).toEqual(closes);
      expect(modify).toHaveBeenCalledTimes(1);
    });

    it('a refused half is tried again; without the switch nothing is closed early', async () => {
      const { run } = await enterWith(0.02);
      run.deps.brokerAccounts.closePosition.mockRejectedValueOnce(new Error('Requote'));
      for (let i = at + 1; i <= stepIndex + 2; i += 1) await run.pass(i + 1, { params });
      expect(run.broker.closes).toEqual([0.01]);
      const plain = await enter(0.02);
      for (let i = at + 1; i <= stepIndex + 2; i += 1) await plain.pass(i + 1);
      expect(plain.broker.closes).toEqual([]);
    });
  });
});
