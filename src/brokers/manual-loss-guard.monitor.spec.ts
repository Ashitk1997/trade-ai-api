import { Types } from 'mongoose';
import { ManualProfitProtectMonitor } from './manual-profit-protect.monitor';

jest.mock('@nestjs/mongoose', () => ({
  ...jest.requireActual('@nestjs/mongoose'),
  InjectModel: () => () => undefined,
}));
jest.mock('@nestjs/common', () => ({
  ...jest.requireActual('@nestjs/common'),
  Injectable: () => (target: object) => target,
  Logger: class { log() {} warn() {} },
}));
jest.mock('./broker-account.service', () => ({ BrokerAccountService: class {} }));
jest.mock('./broker-account.schema', () => ({ BrokerAccount: class {} }));
jest.mock('./schemas/manual-protect-watch.schema', () => ({ ManualProtectWatch: class {} }));
jest.mock('../notifications/push-notification.service', () => ({ PushNotificationService: class {} }));

type Row = Record<string, any> & { _id: Types.ObjectId };

/** Minimal in-memory stand-in for the ManualProtectWatch model (only what the monitor uses). */
function fakeWatchModel() {
  const rows: Row[] = [];
  const matches = (row: Row, q: Record<string, any>) =>
    Object.entries(q).every(([k, v]) => {
      if (v && typeof v === 'object' && '$nin' in v) return !v.$nin.includes(row[k]);
      if (v && typeof v === 'object' && '$in' in v) return v.$in.map(String).includes(String(row[k]));
      if (v && typeof v === 'object' && '$ne' in v) return row[k] !== v.$ne;
      return String(row[k]) === String(v);
    });
  const hydrate = (row: Row) => {
    let dirty = false;
    return new Proxy(row, {
      get(target, prop) {
        if (prop === 'save') return async () => { dirty = false; };
        if (prop === 'isModified') return () => dirty;
        return target[prop as string];
      },
      set(target, prop, value) {
        target[prop as string] = value;
        dirty = true;
        return true;
      },
    });
  };
  return {
    rows,
    findOne: (q: Record<string, any>) => ({ exec: async () => { const r = rows.find((row) => matches(row, q)); return r ? hydrate(r) : null; } }),
    find: (q: Record<string, any>) => ({ exec: async () => rows.filter((row) => matches(row, q)).map(hydrate) }),
    create: async (doc: Record<string, any>) => {
      const row: Row = { _id: new Types.ObjectId(), profitProtectCycles: 0, lossGuardCycles: 0, ...doc };
      rows.push(row);
      return hydrate(row);
    },
    deleteOne: (q: { _id: Types.ObjectId }) => ({ exec: async () => { const i = rows.findIndex((r) => String(r._id) === String(q._id)); if (i >= 0) rows.splice(i, 1); } }),
    deleteMany: (q: Record<string, any>) => ({ exec: async () => { for (let i = rows.length - 1; i >= 0; i -= 1) if (matches(rows[i], q)) rows.splice(i, 1); } }),
  };
}

describe('ManualProfitProtectMonitor loss guard', () => {
  const ownerId = new Types.ObjectId();
  const accountId = new Types.ObjectId();
  const t0 = new Date('2026-12-14T10:00:00Z').getTime();
  const at = (sec: number) => jest.setSystemTime(t0 + sec * 1000);

  let bid: number;
  let positions: Array<Record<string, any>>;
  let placeOrder: jest.Mock;
  let closePosition: jest.Mock;
  let watches: ReturnType<typeof fakeWatchModel>;
  let monitor: ManualProfitProtectMonitor;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    at(0);
    bid = 4000;
    positions = [{ ticket: 111, symbol: 'XAUUSD', side: 'BUY', volume: 0.2, priceOpen: 4000, stopLoss: 3990, takeProfit: 4020, comment: 'TradeAIPro-Manual' }];
    closePosition = jest.fn(async (_o: string, _a: string, input: { ticket: number }) => {
      positions = positions.filter((p) => p.ticket !== input.ticket);
    });
    let next = 500;
    placeOrder = jest.fn(async (_o: string, _a: string, input: Record<string, any>) => {
      const ticket = next++;
      positions.push({ ticket, symbol: 'XAUUSD', side: 'BUY', volume: input.volume, priceOpen: bid + 0.3, stopLoss: input.stopLoss, takeProfit: input.takeProfit, comment: input.comment });
      return { execution: { order: ticket } };
    });
    const brokers = {
      listOpenPositions: async () => ({ positions }),
      symbolQuote: async () => ({ bid, ask: bid + 0.3 }),
      closePosition,
      placeOrder,
    };
    const account = {
      _id: accountId,
      ownerId,
      manualProfitProtect: { enabled: false, lossGuard: { enabled: true, bufferPips: 30, reEntryDelaySec: 10 } },
    };
    const accounts = { find: () => ({ select: () => ({ limit: () => ({ exec: async () => [account] }) }) }) };
    watches = fakeWatchModel();
    const moduleRef = { get: () => ({ notifyOwner: jest.fn() }) };
    monitor = new ManualProfitProtectMonitor(brokers as never, accounts as never, watches as never, moduleRef as never);
  });

  afterEach(() => jest.useRealTimers());

  it('closes at 3997, keeps waiting while flat, re-enters with the original lot and SL, ends at 3990', async () => {
    await monitor.tick();
    expect(watches.rows).toHaveLength(1);
    expect(watches.rows[0].lossGuardExitPrice).toBe(3997);

    bid = 3996.8;
    await monitor.tick();
    expect(closePosition).toHaveBeenCalledWith(String(ownerId), String(accountId), { ticket: 111, volume: 0, slippage: 30 });
    expect(watches.rows[0].profitProtectPhase).toBe('WATCH_LOSS_REENTRY');

    // The closed ticket's row survives the sweep of closed tickets while waiting.
    at(3);
    bid = 3995;
    await monitor.tick();
    expect(watches.rows).toHaveLength(1);

    at(5);
    bid = 3997.5;
    await monitor.tick();
    at(16);
    await monitor.tick();
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder.mock.calls[0][2]).toMatchObject({ orderType: 'MARKET_BUY', volume: 0.2, stopLoss: 3990, takeProfit: 4020, comment: 'TradeAIPro-Manual-LG' });
    expect(watches.rows).toHaveLength(1);
    expect(watches.rows[0]).toMatchObject({ ticket: 500, profitProtectPhase: 'ACTIVE', lossGuardExitPrice: 3997, lossGuardStopLoss: 3990, lossGuardCycles: 1 });

    at(20);
    bid = 3996;
    await monitor.tick();
    expect(closePosition).toHaveBeenLastCalledWith(String(ownerId), String(accountId), { ticket: 500, volume: 0, slippage: 30 });

    at(30);
    bid = 3989.9;
    await monitor.tick();
    expect(watches.rows).toHaveLength(0);
    at(60);
    bid = 3999;
    await monitor.tick();
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });

  it('keeps the re-entry row while the broker has not listed the new position yet', async () => {
    placeOrder.mockImplementationOnce(async () => ({ execution: { order: 900 } })); // not listed yet
    bid = 3996;
    await monitor.tick();
    at(5);
    bid = 3998;
    await monitor.tick();
    at(16);
    const tick = monitor.tick();
    await jest.advanceTimersByTimeAsync(3000); // the SL check looks for the new position a few times
    await tick;
    expect(placeOrder).toHaveBeenCalledTimes(1);
    at(30);
    await monitor.tick();
    expect(watches.rows.map((r) => r.ticket)).toEqual([900]);
    // Still not listed after the grace minute: the row is swept as a closed ticket.
    at(90);
    await monitor.tick();
    expect(watches.rows).toHaveLength(0);
  });

  it('does not touch positions that are not TradeAIPro manual trades', async () => {
    positions[0].comment = 'someone-else';
    bid = 3995;
    await monitor.tick();
    expect(closePosition).not.toHaveBeenCalled();
  });
});
