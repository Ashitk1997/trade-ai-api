jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: Function) => target,
  Logger: class Logger { log() {} warn() {} },
  BadRequestException: class BadRequestException extends Error {},
  BadGatewayException: class BadGatewayException extends Error {},
  ConflictException: class ConflictException extends Error {},
  NotFoundException: class NotFoundException extends Error {},
  ServiceUnavailableException: class ServiceUnavailableException extends Error {},
}));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }));
jest.mock('../news', () => ({
  NewsBlockedException: class NewsBlockedException extends Error {},
  NewsRiskFilterService: class NewsRiskFilterService {},
}));

import { Types } from 'mongoose';
import { BrokerAccountService } from './broker-account.service';

describe('broker trade history account filter', () => {
  const ownerId = new Types.ObjectId().toString();
  const accountIds = [new Types.ObjectId().toString(), new Types.ObjectId().toString()];
  const accounts = accountIds.map((id, index) => ({
    id, _id: new Types.ObjectId(id), ownerId: new Types.ObjectId(ownerId),
    platform: 'MT5', connectionStatus: 'CONNECTED', terminalId: `terminal-${index}`,
    brokerName: 'Broker', accountLogin: `100${index}`, currency: 'USD',
    get: () => undefined,
  }));
  const findAccounts = jest.fn((query: { ownerId: Types.ObjectId; _id?: string }) => ({
    sort: () => ({
      exec: async () => accounts.filter((account) =>
        String(account.ownerId) === String(query.ownerId) && (!query._id || account.id === query._id)),
    }),
  }));
  const journalRows: Array<Record<string, unknown>> = [];
  const findJournal = jest.fn((_query: Record<string, unknown>) => ({
    sort: () => ({ limit: () => ({ lean: () => ({ exec: async () => journalRows }) }) }),
  }));
  const history = jest.fn(async (_platform: string, terminalId: string) => [{
    ticket: terminalId === 'terminal-0' ? 100 : 200,
    symbol: 'XAUUSD', side: 'BUY' as const, volume: 0.1, priceOpen: 2600,
    priceClose: 2605, profit: 5, closedAt: Date.parse('2026-11-26T12:00:00Z') / 1000,
  }]);
  const pages = jest.fn(async (platform: string, terminalId: string, _input?: { since?: number }) =>
    ({ rows: await history(platform, terminalId), complete: true }));
  const accountSummary = jest.fn();

  const service = new BrokerAccountService(
    { find: findAccounts } as never, {} as never, {} as never,
    { find: findJournal } as never, {} as never,
    { tradeHistory: history, tradeHistoryPages: pages, accountSummary } as never, {} as never, {} as never, {} as never,
  );

  beforeEach(() => {
    findAccounts.mockClear();
    findJournal.mockClear();
    history.mockClear();
    accountSummary.mockClear();
    journalRows.length = 0;
    accounts[0].connectionStatus = 'CONNECTED';
  });

  it('fetches and returns only the selected account within the requested IST dates', async () => {
    const result = await service.listTradeHistory(ownerId, accountIds[1], {
      fromIst: '2026-11-26', toIst: '2026-11-26', pageSize: 200,
    });
    expect(history).toHaveBeenCalledTimes(1);
    expect(pages).toHaveBeenCalledWith('MT5', 'terminal-1', { since: Date.parse('2026-11-26T00:00:00+05:30') / 1000 });
    expect(result.warnings).toEqual([]);
    expect(String(findJournal.mock.calls[0][0].accountId)).toBe(accountIds[1]);
    expect(result.trades).toEqual([expect.objectContaining({ accountId: accountIds[1], ticket: 200, priceClose: 2605 })]);
    expect(result.summary.totalProfit).toBe(5);
  });

  it('surfaces broker failures while retaining available journal results', async () => {
    journalRows.push({
      accountId: new Types.ObjectId(accountIds[0]), ticket: 42, symbol: 'XAUUSD',
      side: 'BUY', volume: 0.1, entryPrice: 2600, usd: 3, closedAt: new Date('2026-11-26T12:00:00Z'),
    });
    history.mockRejectedValueOnce(new Error('terminal unavailable'));
    const result = await service.listTradeHistory(ownerId, accountIds[0]);
    expect(result.trades).toEqual([expect.objectContaining({ ticket: 42, profit: 3, source: 'journal' })]);
    expect(result.warnings).toEqual([expect.stringContaining('MT5 history could not be loaded')]);
  });

  it('rejects an account that does not belong to the owner', async () => {
    await expect(service.listTradeHistory(ownerId, new Types.ObjectId().toString())).rejects.toThrow('Broker account not found.');
    expect(history).not.toHaveBeenCalled();
  });

  it('filters broker trades by close date', async () => {
    const result = await service.listTradeHistory(ownerId, accountIds[0], {
      fromIst: '2026-11-27', toIst: '2026-11-27',
    });
    expect(result.trades).toEqual([]);
    expect(result.summary.byAccount[0].tradeCount).toBe(0);
  });

  it('warns when MT5 did not send everything', async () => {
    pages.mockResolvedValueOnce({ rows: [], complete: false });
    const result = await service.listTradeHistory(ownerId, accountIds[0], { fromIst: '2026-11-26', toIst: '2026-11-26' });
    expect(result.warnings).toEqual([expect.stringContaining('some older trades may be missing')]);
  });

  it('warns when the selected account is disconnected', async () => {
    accounts[0].connectionStatus = 'DISCONNECTED';
    const result = await service.listTradeHistory(ownerId, accountIds[0]);
    expect(history).not.toHaveBeenCalled();
    expect(result.warnings).toEqual([expect.stringContaining('not connected to MT5')]);
  });

  it('loads account choices without refreshing broker snapshots', async () => {
    const result = await service.list(ownerId, { refresh: false });
    expect(result).toHaveLength(2);
    expect(accountSummary).not.toHaveBeenCalled();
  });
});
