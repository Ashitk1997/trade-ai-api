import { FusionAlertMt5Service } from './fusion-alert-mt5.service';
import { fusionMessageId } from './fusion-mt5.util';
import type { SymbolFusionResult } from '../sentiment/fusion.service';

const A = '65a000000000000000000001';
const B = '65a000000000000000000002';
const OLD = '65b000000000000000000001';
const NEW = '65b000000000000000000002';
const result = {
  symbol: 'BTCUSD', timeframe: '15m', decision: 'BUY', entry: 100, sl: 90, tp1: 110, pulseSummary: '',
} as SymbolFusionResult;

async function run(opts: {
  executions?: Record<string, unknown>[];
  noEarlier?: boolean;
  live?: Record<string, { ticket: number; comment?: string }[]>;
  unreadable?: boolean;
  protect?: boolean;
  everyAlert?: boolean;
}) {
  const earlier = opts.noEarlier ? [] : [{ _id: OLD, mt5TradeExecutions: opts.executions ?? [] }];
  const chain: Record<string, unknown> = {};
  for (const k of ['sort', 'limit', 'select']) chain[k] = () => chain;
  chain.lean = async () => earlier;
  const find = jest.fn(() => chain);
  const updateOne = jest.fn(async (..._args: any[]) => undefined);
  const execute = jest.fn(async (..._args: any[]) => ({ executions: [{ tradeTicket: 9, accountId: A }] }));
  const readLiveOrders = jest.fn(async (_o: string, id: string) => {
    if (opts.unreadable) throw new Error('offline');
    return opts.live?.[id] ?? [];
  });
  const service = new FusionAlertMt5Service(
    { executeWithTargets: execute } as never,
    {} as never,
    { find, updateOne } as never,
    { readLiveOrders } as never,
  );
  await service.maybeExecuteNewAlert('owner', NEW, result, {
    mt5AutoTradeEnabled: true,
    mt5AutoTradeEveryAlert: opts.everyAlert,
    mt5AutoTradeAccounts: [{ accountId: A, volume: 0.01, profitProtect: { enabled: opts.protect } }, { accountId: B, volume: 0.01 }],
  } as never);
  return {
    accounts: (execute.mock.calls[0]?.[2] ?? []).map((t: { accountId: string }) => t.accountId),
    error: updateOne.mock.calls.map((c) => c[1].$set?.mt5AutoTradeError).find(Boolean) as string | undefined,
    find,
    readLiveOrders,
    omitTakeProfit: execute.mock.calls[0]?.[3]?.omitTakeProfit,
    saved: updateOne.mock.calls.map((c) => c[1].$set?.mt5TradeExecutions).find(Boolean),
  };
}

describe('Fusion auto-trade with a trade already running', () => {
  it('skips only the account that still holds the earlier trade', async () => {
    const r = await run({ executions: [{ accountId: A, tradeTicket: 5 }], live: { [A]: [{ ticket: 5 }] } });
    expect(r.accounts).toEqual([B]);
    expect(r.find).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'owner', symbol: 'BTCUSD', decision: 'BUY' }));
  });

  it('trades every alert when that is switched on, without asking for the open trades', async () => {
    const r = await run({ everyAlert: true, unreadable: true, executions: [{ accountId: A, tradeTicket: 5 }], live: { [A]: [{ ticket: 5 }] } });
    expect(r.accounts).toEqual([A, B]);
    expect(r.error).toBeUndefined();
    expect(r.readLiveOrders).not.toHaveBeenCalled();
  });

  it('trades again once the earlier trade is closed, ignoring unrelated positions', async () => {
    const r = await run({ executions: [{ accountId: A, tradeTicket: 5 }], live: { [A]: [{ ticket: 77, comment: 'manual' }] } });
    expect(r.accounts).toEqual([A, B]);
  });

  it('recognises an order whose ticket was never stored by its comment', async () => {
    const order = { ticket: 8, comment: `TG-${fusionMessageId(OLD)}` };
    const r = await run({ live: { [A]: [order], [B]: [order] } });
    expect(r.accounts).toEqual([]);
    expect(r.error).toContain('already running');
  });

  it('opens nothing when open trades cannot be checked', async () => {
    const r = await run({ unreadable: true });
    expect(r.accounts).toEqual([]);
    expect(r.error).toContain('could not check open trades');
  });

  it('does not query the broker for a first trade', async () => {
    const r = await run({ noEarlier: true });
    expect(r.accounts).toEqual([A, B]);
    expect(r.readLiveOrders).not.toHaveBeenCalled();
  });

  it('sends the TP to the broker and marks the trade when the profit protection is off', async () => {
    const off = await run({ noEarlier: true, protect: false });
    expect(off.omitTakeProfit).toBe(false);
    expect(off.saved).toEqual([{ tradeTicket: 9, accountId: A, profitProtectOff: true }]);
    const on = await run({ noEarlier: true });
    expect(on.omitTakeProfit).toBe(true);
    expect(on.saved).toEqual([{ tradeTicket: 9, accountId: A }]);
  });

  it('counts a trade waiting for automatic re-entry as running', async () => {
    const { hasRunningFusionTrade } = await import('./fusion-open-trade.util');
    const earlier = [{ _id: OLD, mt5TradeExecutions: [{ accountId: A, tradeTicket: 5, profitProtectPhase: 'WATCH_REENTRY' }] }];
    const target = (enabled: boolean) => ({ accountId: A, volume: 0.01, profitProtect: { enabled } }) as never;
    expect(hasRunningFusionTrade(target(true), earlier, [])).toBe(true);
    expect(hasRunningFusionTrade(target(false), earlier, [])).toBe(false);
  });
});
