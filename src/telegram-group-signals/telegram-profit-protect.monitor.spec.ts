import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { PushNotificationService } from '../notifications/push-notification.service';
import { TelegramIngestedSignal } from './schemas/telegram-ingested-signal.schema';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { TelegramProfitProtectMonitor } from './telegram-profit-protect.monitor';

jest.mock('@nestjs/mongoose', () => ({
  ...jest.requireActual('@nestjs/mongoose'),
  InjectModel: () => () => undefined,
}));
jest.mock('@nestjs/common', () => ({
  ...jest.requireActual('@nestjs/common'),
  Injectable: () => (target: object) => target,
  Logger: class { log() {} warn() {} },
}));
jest.mock('../brokers/broker-account.service', () => ({ BrokerAccountService: class {} }));
jest.mock('../notifications/push-notification.service', () => ({ PushNotificationService: class {} }));
jest.mock('./schemas/telegram-ingested-signal.schema', () => ({ TelegramIngestedSignal: class {} }));
jest.mock('./schemas/telegram-user-link.schema', () => ({ TelegramUserLink: class {} }));

describe('TelegramProfitProtectMonitor scheduling', () => {
  const exec = jest.fn();
  const find = jest.fn(() => ({ select: () => ({ exec }) }));
  const signalExec = jest.fn();
  const symbolQuote = jest.fn();
  const listOpenPositions = jest.fn();
  let monitor: TelegramProfitProtectMonitor;

  beforeEach(() => {
    exec.mockReset().mockResolvedValue([]);
    find.mockClear();
    signalExec.mockReset().mockResolvedValue([]);
    symbolQuote.mockReset();
    listOpenPositions.mockReset();
    const brokers: BrokerAccountService = Object.create(BrokerAccountService.prototype);
    brokers.symbolQuote = symbolQuote;
    brokers.listOpenPositions = listOpenPositions;
    brokers.resolveBrokerSymbol = async (_owner: string, _account: string, symbol: string) => symbol;
    brokers.symbolConfig = async () => ({});
    const notifications: PushNotificationService = Object.create(PushNotificationService.prototype);
    const signals: Model<TelegramIngestedSignal> = Object.create(Model);
    Object.defineProperty(signals, 'find', { value: () => ({ limit: () => ({ exec: signalExec }) }) });
    const links: Model<TelegramUserLink> = Object.create(Model);
    Object.defineProperty(links, 'find', { value: find });
    const fusionSettings = Object.create(Model);
    Object.defineProperty(fusionSettings, 'findOne', { value: () => ({ exec: async () => null }) });
    const fusionAlerts = Object.create(Model);
    Object.defineProperty(fusionAlerts, 'find', {
      value: () => ({ sort: () => ({ limit: () => ({ exec: async () => [] }) }) }),
    });
    monitor = new TelegramProfitProtectMonitor(brokers, notifications, signals, links, fusionSettings, fusionAlerts);
    jest.useFakeTimers();
    monitor.onModuleInit();
  });

  afterEach(() => {
    monitor.onModuleDestroy();
    jest.useRealTimers();
  });

  it('checks once per second and stops after shutdown', async () => {
    await jest.advanceTimersByTimeAsync(999);
    expect(find).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1001);
    expect(find).toHaveBeenCalledTimes(2);
    monitor.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(1000);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('does not overlap a slow check and resumes on the next interval', async () => {
    let release: () => void = () => { throw new Error('Pending query was not started'); };
    exec.mockImplementationOnce(() => new Promise<never[]>((resolve) => {
      release = () => resolve([]);
    }));
    await jest.advanceTimersByTimeAsync(3000);
    expect(find).toHaveBeenCalledTimes(1);
    release();
    await jest.advanceTimersByTimeAsync(1000);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('fetches a fresh quote and updates the peak each second for an active trade', async () => {
    const ownerId = new Types.ObjectId();
    const accountId = new Types.ObjectId();
    const execution = {
      accountId,
      tradeTicket: 123,
      profitProtectPhase: 'ACTIVE',
      entryPrice: 100,
      maxFavorablePrice: 100,
    };
    const save = jest.fn().mockResolvedValue(undefined);
    exec.mockResolvedValue([{
      ownerId,
      autoTradeAccounts: [{ accountId, volume: 0.1, profitProtect: { enabled: true } }],
    }]);
    signalExec.mockResolvedValue([{
      payload: { symbol: 'XAUUSD', direction: 'BUY', stopLoss: 90, targets: [] },
      tradeExecutions: [execution],
      save,
    }]);
    symbolQuote.mockResolvedValueOnce({ bid: 105, ask: 105.1 })
      .mockResolvedValueOnce({ bid: 107, ask: 107.1 });
    listOpenPositions.mockResolvedValue({ positions: [{ ticket: 123, volume: 0.1 }] });

    await jest.advanceTimersByTimeAsync(2000);

    expect(symbolQuote).toHaveBeenCalledTimes(2);
    expect(execution.maxFavorablePrice).toBe(107);
    expect(save).toHaveBeenCalledTimes(2);
  });
});
