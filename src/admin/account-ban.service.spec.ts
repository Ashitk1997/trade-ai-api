import { Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { TelegramAuthService } from '../telegram-group-signals/telegram-auth.service';
import { AccountBanService } from './account-ban.service';

type Doc = Record<string, unknown>;

/** Enough of a MongoDB collection for the ban: equality, $ne, $in, $exists and $or filters. */
function collection(rows: Doc[]) {
  const matchValue = (value: unknown, cond: unknown): boolean => {
    if (cond && typeof cond === 'object' && !(cond instanceof Types.ObjectId)) {
      const c = cond as Record<string, unknown>;
      if ('$ne' in c) return String(value) !== String(c.$ne);
      if ('$in' in c) return (c.$in as unknown[]).map(String).includes(String(value));
      if ('$exists' in c) return (value !== undefined) === c.$exists;
    }
    return String(value) === String(cond);
  };
  const matches = (row: Doc, filter: Doc): boolean => Object.entries(filter).every(([key, cond]) =>
    key === '$or' ? (cond as Doc[]).some((f) => matches(row, f)) : matchValue(row[key], cond));
  return {
    rows,
    find: (filter: Doc) => ({ toArray: async () => rows.filter((r) => matches(r, filter)) }),
    findOne: async (filter: Doc) => rows.find((r) => matches(r, filter)) ?? null,
    distinct: async (field: string, filter: Doc) => [...new Set(rows.filter((r) => matches(r, filter)).map((r) => r[field]))],
    updateMany: async (filter: Doc, update: { $set: Doc }) => {
      const hit = rows.filter((r) => matches(r, filter));
      hit.forEach((r) => Object.assign(r, update.$set));
      return { modifiedCount: hit.length };
    },
    deleteMany: async (filter: Doc) => {
      const keep = rows.filter((r) => !matches(r, filter));
      const deletedCount = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { deletedCount };
    },
  };
}

describe('AccountBanService', () => {
  const userId = '507f1f77bcf86cd799439011';
  const oid = new Types.ObjectId(userId);

  function setup(indiaTrades: Doc[] = []) {
    const main: Record<string, ReturnType<typeof collection>> = {
      brokerAccounts: collection([
        { _id: 'a1', ownerId: oid, connectionStatus: 'CONNECTED' },
        { _id: 'a2', ownerId: oid, connectionStatus: 'DISCONNECTED' },
      ]),
      telegram_user_links: collection([{ _id: 't1', ownerId: oid, status: 'connected', autoTradeEnabled: true }]),
      autoTradeSessions: collection([{ ownerId: oid, enabled: true }]),
      push_devices: collection([{ ownerId: oid }]),
      users: collection([{ _id: oid, suspended: true }]),
    };
    const india: Record<string, ReturnType<typeof collection>> = {
      trades: collection(indiaTrades),
      broker_accounts: collection([{ ownerId: userId, brokerId: 'dhan' }]),
      deployments: collection([{ ownerId: userId, enabled: true }]),
      alert_signals: collection([{ ownerId: userId, status: 'WAITING' }]),
    };
    const pick = (set: Record<string, ReturnType<typeof collection>>) => (name: string) => (set[name] ??= collection([]));
    const indiaDb = { collection: pick(india) };
    const connection = { collection: pick(main), useDb: () => indiaDb };
    const brokers = { disconnect: jest.fn().mockResolvedValue({}) };
    const telegram = { disconnect: jest.fn().mockResolvedValue({ ok: true }) };
    const moduleRef = {
      get: (type: unknown) => (type === BrokerAccountService ? brokers : type === TelegramAuthService ? telegram : null),
    };
    const config = { get: () => undefined };
    const service = new AccountBanService(connection as never, config as never, moduleRef as never);
    return { service, main, india, brokers, telegram };
  }

  it('stops everything and disconnects MT5, Telegram and the India broker', async () => {
    const { service, main, india, brokers, telegram } = setup([{ ownerId: userId, status: 'WAITING' }]);
    const result = await service.stopEverything(userId);

    expect(brokers.disconnect).toHaveBeenCalledTimes(1);
    expect(brokers.disconnect).toHaveBeenCalledWith(userId, 'a1');
    expect(telegram.disconnect).toHaveBeenCalledWith(userId);
    expect(india.broker_accounts.rows).toHaveLength(0);
    expect(main.autoTradeSessions.rows[0].enabled).toBe(false);
    expect(main.telegram_user_links.rows[0].autoTradeEnabled).toBe(false);
    expect(main.push_devices.rows).toHaveLength(0);
    expect(india.deployments.rows[0].enabled).toBe(false);
    expect(india.trades.rows[0]).toMatchObject({ status: 'CANCELLED', exitReason: 'STOPPED' });
    expect(india.alert_signals.rows[0]).toMatchObject({ status: 'CANCELLED' });
    expect(result).toMatchObject({ mt5Disconnected: 1, telegramSignedOut: 1, indiaBrokerRemoved: 1 });
  });

  it('keeps the India broker login while a trade is open, and removes it once the trade has closed', async () => {
    const trade = { ownerId: userId, status: 'OPEN' };
    const { service, india } = setup([trade]);
    const result = await service.stopEverything(userId);
    expect(result.indiaBrokerRemoved).toBe(0);
    expect(india.broker_accounts.rows).toHaveLength(1);

    await service.sweepIndiaBrokers();
    expect(india.broker_accounts.rows).toHaveLength(1);

    trade.status = 'CLOSED';
    await service.sweepIndiaBrokers();
    expect(india.broker_accounts.rows).toHaveLength(0);
  });

  it('a step that fails does not stop the others', async () => {
    const { service, brokers, telegram, india } = setup();
    brokers.disconnect.mockRejectedValue(new Error('terminal down'));
    const result = await service.stopEverything(userId);
    expect(result.mt5Disconnected).toBe(0);
    expect(telegram.disconnect).toHaveBeenCalled();
    expect(india.broker_accounts.rows).toHaveLength(0);
  });
});
