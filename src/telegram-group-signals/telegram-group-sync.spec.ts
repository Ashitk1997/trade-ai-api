jest.mock('@nestjs/common', () => ({
  ...jest.requireActual('@nestjs/common'),
  Injectable: () => (target: unknown) => target,
  BadRequestException: class BadRequestException extends Error {},
  NotFoundException: class NotFoundException extends Error {},
  ServiceUnavailableException: class ServiceUnavailableException extends Error {},
}));
jest.mock('@nestjs/mongoose', () => ({
  ...jest.requireActual('@nestjs/mongoose'),
  InjectModel: () => () => undefined,
}));
jest.mock('./telegram-auth.service', () => ({ TelegramAuthService: class {} }));
jest.mock('./telegram-group-discovery.service', () => ({ TelegramGroupDiscoveryService: class {} }));
jest.mock('./telegram-history-import.service', () => ({ TelegramHistoryImportService: class {} }));
jest.mock('./telegram-group-listener.service', () => ({ TelegramGroupListenerService: class {} }));
jest.mock('./telegram-group-message-forward.service', () => ({ TelegramGroupMessageForwardService: class {} }));
jest.mock('./schemas/telegram-ingested-signal.schema', () => ({ TelegramIngestedSignal: class {} }));
jest.mock('./schemas/telegram-monitored-group.schema', () => ({ TelegramMonitoredGroup: class {} }));
jest.mock('./schemas/telegram-user-link.schema', () => ({ TelegramUserLink: class {} }));
jest.mock('../auto-trade/trade-journal.service', () => ({ istPeriodStart: jest.fn() }));
jest.mock('./telegram-signals-xlsx.util', () => ({ buildTelegramSignalsXlsx: jest.fn() }));
jest.mock('./dto/telegram-group-signals.dto', () => ({ TelegramSignalsExportDto: class {} }));

import { TelegramGroupSignalsService } from './telegram-group-signals.service';

describe('Smart Order settings', () => {
  const ownerId = '507f1f77bcf86cd799439011';
  const accountId = '507f1f77bcf86cd799439012';

  it('saves multiple orders for a selected account', async () => {
    const update = jest.fn().mockReturnValue({ exec: async () => ({}) });
    const service: TelegramGroupSignalsService = Object.assign(
      Object.create(TelegramGroupSignalsService.prototype),
      {
        links: {
          findOne: jest.fn().mockReturnValue({
            exec: async () => ({ autoTradeAccounts: [{ accountId, volume: 0.01 }] }),
          }),
          findOneAndUpdate: update,
        },
        connectionStatus: jest.fn().mockResolvedValue({ smartOrderEnabled: true }),
      },
    );
    const orders = [
      { accountId, volume: 0.01, stopLossPoints: 5, takeProfitPoints: 10 },
      { accountId, volume: 0.02, stopLossPoints: 7, takeProfitPoints: 20 },
    ];
    await expect(service.setSmartOrder(ownerId, { enabled: true, orders }))
      .resolves.toEqual({ smartOrderEnabled: true });
    expect(update).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ smartOrderEnabled: true, smartOrders: [
        expect.objectContaining({ volume: 0.01, stopLossPoints: 5, takeProfitPoints: 10 }),
        expect.objectContaining({ volume: 0.02, stopLossPoints: 7, takeProfitPoints: 20 }),
      ] }),
      expect.objectContaining({ runValidators: true }),
    );
  });

  it('does not enable orders for an unselected account', async () => {
    const update = jest.fn();
    const service: TelegramGroupSignalsService = Object.assign(
      Object.create(TelegramGroupSignalsService.prototype),
      {
        links: {
          findOne: jest.fn().mockReturnValue({ exec: async () => ({ autoTradeAccounts: [] }) }),
          findOneAndUpdate: update,
        },
      },
    );
    await expect(service.setSmartOrder(ownerId, {
      enabled: true, orders: [{ accountId, volume: 0.01, stopLossPoints: 5, takeProfitPoints: 10 }],
    })).rejects.toThrow('Select each smart order account');
    expect(update).not.toHaveBeenCalled();
  });
});

describe('syncDiscoveredGroups', () => {
  const ownerId = '507f1f77bcf86cd799439011';

  it('updates current chats and removes only undiscovered chats for the owner', async () => {
    const discover = jest.fn().mockResolvedValue([
      { chatId: '-100111', title: 'Renamed', isOwnGroup: true },
      { chatId: '-100222', title: 'Another', isOwnGroup: false },
    ]);
    const findOne = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({ enabled: true }) });
    const update = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(undefined) });
    const remove = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(undefined) });
    const refresh = jest.fn().mockResolvedValue(undefined);
    const service: TelegramGroupSignalsService = Object.assign(
      Object.create(TelegramGroupSignalsService.prototype),
      {
        discovery: { listGroups: discover },
        groups: { findOne, findOneAndUpdate: update, deleteMany: remove },
        listener: { refreshOwner: refresh },
        listMonitoredGroups: jest.fn().mockResolvedValue([]),
      },
    );

    await service.syncDiscoveredGroups(ownerId);

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: '-100111' }),
      expect.objectContaining({ title: 'Renamed', enabled: true }),
      { upsert: true },
    );
    expect(remove).toHaveBeenLastCalledWith({
      ownerId: expect.objectContaining({}),
      chatId: { $nin: ['-100111', '-100222'] },
    });
    expect(String(remove.mock.calls.at(-1)?.[0].ownerId)).toBe(ownerId);
    expect(refresh).toHaveBeenCalledWith(ownerId);
  });

  it('does not change saved groups when Telegram discovery fails', async () => {
    const remove = jest.fn();
    const update = jest.fn();
    const service: TelegramGroupSignalsService = Object.assign(
      Object.create(TelegramGroupSignalsService.prototype),
      {
        discovery: { listGroups: jest.fn().mockRejectedValue(new Error('scan failed')) },
        groups: { findOneAndUpdate: update, deleteMany: remove },
      },
    );

    await expect(service.syncDiscoveredGroups(ownerId)).rejects.toThrow('scan failed');
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('does not remove saved groups when discovery unexpectedly returns no groups', async () => {
    const remove = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(undefined) });
    const service: TelegramGroupSignalsService = Object.assign(
      Object.create(TelegramGroupSignalsService.prototype),
      {
        discovery: { listGroups: jest.fn().mockResolvedValue([]) },
        groups: { deleteMany: remove },
      },
    );

    await expect(service.syncDiscoveredGroups(ownerId)).rejects.toThrow('Saved groups were not changed');
    expect(remove).not.toHaveBeenCalled();
  });
});
