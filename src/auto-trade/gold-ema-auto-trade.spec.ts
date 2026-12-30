import { scanGoldEma } from '../strategies/gold-ema.strategy';
import type { PriceBar } from '../strategies/strategy.types';
import { GOLD_EMA_ENGINE } from './gold-ema-auto-trade';
import { IchimokuContext, IchimokuDeps, IchimokuState, runIchimokuCycle } from './ichimoku-auto-trade';

const T0 = Date.parse('2026-01-05T00:00:00Z') / 1000;
const M15 = 900;
const steps = (from: number, count: number, step: number) => Array.from({ length: count }, (_, i) => from + (i + 1) * step);
const closes = [...steps(4000, 260, -0.5), ...steps(3870, 200, 1), ...steps(4070, 150, -1)];
const BARS: PriceBar[] = closes.map((close, i) => {
  const open = closes[i - 1] ?? close;
  return { time: T0 + i * M15, open, high: Math.max(open, close) + 0.5, low: Math.min(open, close) - 0.5, close };
});
const [buy, sell] = scanGoldEma(BARS).trades;
const indexOf = (time: number) => BARS.findIndex((bar) => bar.time === time);

function terminal(serverName = 'Broker-Demo', symbol = 'XAUUSD') {
  const events: string[] = [];
  const orders: Array<Record<string, unknown>> = [];
  const journal: Array<Record<string, unknown>> = [];
  let positions: Array<Record<string, unknown>> = [];
  let state: IchimokuState = {};
  let closed = 0;
  const tick = () => ({ bid: BARS[closed - 1].close, ask: BARS[closed - 1].close + 0.2 });
  const deps = {
    brokerAccounts: {
      placeOrder: async (_o: string, _a: string, order: Record<string, unknown>) => {
        orders.push(order);
        events.push(`open ${order.side}`);
        positions.push({ ...order, ticket: 500 + orders.length });
        return { execution: { order: 500 + orders.length, price: order.side === 'BUY' ? tick().ask : tick().bid } };
      },
      closePosition: async (_o: string, _a: string, { ticket }: { ticket: number }) => {
        events.push(`close ${positions.find((row) => row.ticket === ticket)!.side}`);
        positions = positions.filter((row) => row.ticket !== ticket);
        return { execution: {} };
      },
      lookupOrderByComment: async () => ({ status: 'not_found' }),
    },
    connections: {
      priceHistory: async (_p: string, _t: string, query: { maxBars: number }) => BARS.slice(Math.max(0, closed + 1 - query.maxBars), closed + 1),
      listPositions: async () => positions,
      accountSummary: async () => ({ marginMode: 'HEDGING' }),
      symbolSpecification: async () => ({ volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01 }),
      invalidateTerminalPositionReads: () => undefined,
    },
    journal: { recordClose: async (row: Record<string, unknown>) => { journal.push(row); } },
  };
  const pass = async (closedBars: number, more: Partial<IchimokuContext> = {}) => {
    closed = closedBars;
    const result = await runIchimokuCycle(deps as unknown as IchimokuDeps, {
      engine: GOLD_EMA_ENGINE, ownerId: 'o', accountId: 'a', account: { platform: 'MT5', terminalId: 't', serverName } as never,
      symbol, timeframe: 15, volume: 0.01, slippage: 30, params: { emergencyStopPoints: 50 }, state, allowEntries: true,
      tick: async () => tick(), persist: async (next) => { state = structuredClone(next); }, log: () => undefined,
      nowSec: BARS[closedBars - 1].time + M15 + 10, ...more,
    });
    state = structuredClone(result.state);
    return result;
  };
  return { events, orders, journal, pass, state: () => state };
}

describe('Gold 40/75 EMA auto trade on MT5', () => {
  it('trades what the backtest finds: the SELL cross closes the BUY first, then opens the SELL', async () => {
    const run = terminal();
    for (let i = indexOf(buy.time) - 3; i < BARS.length; i += 1) await run.pass(i + 1);
    expect(run.events).toEqual(['open BUY', 'close BUY', 'open SELL']);
    expect(run.orders.map((order) => order.comment)).toEqual([`TAI-GEM-${buy.time}-B`, `TAI-GEM-${sell.time}-S`]);
    expect(run.orders[0]).toMatchObject({ symbol: 'XAUUSD', volume: 0.01, stopLoss: buy.stopLoss });
    expect(run.orders[0].takeProfit).toBeUndefined();
    expect(run.journal).toMatchObject([{ strategyId: 'GOLD_EMA_40_75', side: 'BUY', exitReason: 'OTHER' }]);
    expect(run.state().trade).toMatchObject({ side: 'SELL', status: 'OPEN' });
  });

  it('trades on a real account too, but gold only', async () => {
    const real = terminal('Broker-Live', 'XAUUSD');
    await real.pass(indexOf(buy.time));
    await real.pass(indexOf(buy.time) + 1);
    expect(real.events).toEqual(['open BUY']);
    const euro = terminal('Broker-Live', 'EURUSD');
    await euro.pass(indexOf(buy.time));
    expect((await euro.pass(indexOf(buy.time) + 1)).note).toMatch(/gold only/);
    expect(euro.orders).toEqual([]);
  });

  it('still closes an open trade at the cross after auto trade was stopped, and opens nothing', async () => {
    const run = terminal();
    await run.pass(indexOf(buy.time));
    await run.pass(indexOf(buy.time) + 1);
    await run.pass(indexOf(sell.time) + 1, { allowEntries: false });
    expect(run.events).toEqual(['open BUY', 'close BUY']);
    expect(run.state().trade).toBeUndefined();
  });
});
