import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { PushNotificationService } from '../notifications/push-notification.service';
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

type Exec = Record<string, unknown> & { tradeTicket: number };

/**
 * Loss guard end to end through the monitor (Telegram path; Fusion uses the same rows):
 * BUY 4000, SL 3990, buffer 30 pips (3.0) → exit 3997, re-enter above 3997 after 10 s, end at 3990.
 */
describe('TelegramProfitProtectMonitor loss guard', () => {
  const ownerId = new Types.ObjectId().toHexString();
  const accountId = new Types.ObjectId();
  const t0 = new Date('2026-12-14T10:00:00Z').getTime();

  let bid = 4000;
  let openPositions: Array<{ ticket: number; symbol: string; side: 'BUY'; volume: number; priceOpen: number; stopLoss: number }>;
  let closePosition: jest.Mock;
  let placeOrder: jest.Mock;
  let notifyOwner: jest.Mock;
  let monitor: TelegramProfitProtectMonitor;
  let exec: Exec;
  let row: { _id: Types.ObjectId; messageId: number; payload: Record<string, unknown>; tradeExecutions: Exec[]; save: jest.Mock };
  const link = {
    ownerId,
    autoTradeEnabled: true,
    autoTradeAccounts: [
      {
        accountId,
        volume: 0.1,
        profitProtect: { enabled: false, lossGuard: { enabled: true, bufferPips: 30, reEntryDelaySec: 10 } },
      },
    ],
  };

  const at = (sec: number) => jest.setSystemTime(t0 + sec * 1000);
  const step = async () => {
    await (monitor as unknown as { runSignalRows: (o: string, l: unknown, r: unknown[]) => Promise<void> }).runSignalRows(ownerId, link, [row]);
  };

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    at(0);
    bid = 4000;
    openPositions = [{ ticket: 111, symbol: 'XAUUSDm', side: 'BUY', volume: 0.1, priceOpen: 4000, stopLoss: 3990 }];
    closePosition = jest.fn(async (_o: string, _a: string, input: { ticket: number }) => {
      openPositions = openPositions.filter((p) => p.ticket !== input.ticket);
    });
    let nextTicket = 222;
    placeOrder = jest.fn(async (_o: string, _a: string, input: { volume: number; stopLoss: number }) => {
      const ticket = nextTicket++;
      openPositions.push({ ticket, symbol: 'XAUUSDm', side: 'BUY', volume: input.volume, priceOpen: bid + 0.3, stopLoss: input.stopLoss });
      return { execution: { order: ticket } };
    });
    notifyOwner = jest.fn();

    const brokers: BrokerAccountService = Object.create(BrokerAccountService.prototype);
    Object.assign(brokers, {
      symbolQuote: async () => ({ bid, ask: bid + 0.3 }),
      listOpenPositions: async () => ({ positions: openPositions }),
      resolveBrokerSymbol: async (_o: string, _a: string, symbol: string) => symbol,
      reconcileSession: async () => undefined,
      closePosition,
      placeOrder,
    });
    const notifications: PushNotificationService = Object.create(PushNotificationService.prototype);
    Object.assign(notifications, { notifyOwner });
    monitor = new TelegramProfitProtectMonitor(
      brokers,
      notifications,
      Object.create(Model),
      Object.create(Model),
      Object.create(Model),
      Object.create(Model),
    );

    exec = { accountId, tradeTicket: 111, tradePending: false, entryPrice: 4000, initialOpenVolume: 0.1 };
    row = {
      _id: new Types.ObjectId(),
      messageId: 77,
      payload: { symbol: 'XAUUSD', direction: 'BUY', stopLoss: 3990, targets: [{ target: 1, price: 4020 }] },
      tradeExecutions: [exec],
      save: jest.fn(async () => undefined),
    };
  });

  afterEach(() => jest.useRealTimers());

  it('exits at 3997, re-enters with the original lot and SL, and stops at the original SL', async () => {
    bid = 3998;
    await step();
    expect(closePosition).not.toHaveBeenCalled();
    expect(exec.lossGuardExitPrice).toBe(3997);
    expect(exec.lossGuardStopLoss).toBe(3990);

    bid = 3996.9;
    await step();
    expect(closePosition).toHaveBeenCalledWith(ownerId, String(accountId), { ticket: 111, volume: 0, slippage: 30 });
    expect(exec.profitProtectPhase).toBe('WATCH_LOSS_REENTRY');
    expect(exec.tradeTicket).toBe(0);
    expect(exec.lastExitKind).toBe('LOSS_GUARD');

    at(2);
    bid = 3998;
    await step();
    expect(placeOrder).not.toHaveBeenCalled();

    at(13);
    bid = 3998.2;
    await step();
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder.mock.calls[0][2]).toMatchObject({ orderType: 'MARKET_BUY', volume: 0.1, stopLoss: 3990, comment: 'TG-lg77' });
    expect(exec.tradeTicket).toBe(222);
    expect(exec.profitProtectPhase).toBe('ACTIVE');
    expect(exec.lossGuardCycles).toBe(1);
    expect(exec.lossGuardExitPrice).toBe(3997);

    // Second dip: the exit level stays at 3997 (not re-based on the re-entry fill).
    at(20);
    bid = 3996.5;
    await step();
    expect(closePosition).toHaveBeenLastCalledWith(ownerId, String(accountId), { ticket: 222, volume: 0, slippage: 30 });
    expect(exec.profitProtectPhase).toBe('WATCH_LOSS_REENTRY');

    at(40);
    bid = 3990;
    await step();
    expect(exec.profitProtectPhase).toBe('COMPLETE');
    expect(exec.lossGuardDone).toBe(true);

    at(80);
    bid = 3999;
    await step();
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });

  it('AI re-entry uses the SL points set for the symbol, measured from the fill', async () => {
    const pp = link.autoTradeAccounts[0].profitProtect as Record<string, any>;
    const before = { ...pp.lossGuard };
    Object.assign(pp.lossGuard, { aiReentry: true, aiReentrySlPoints: 5 });
    pp.reEntrySlBySymbol = [{ symbol: 'BTCUSD', points: 50 }, { symbol: 'XAUUSD', points: 3 }];
    (monitor as unknown as { directions: unknown }).directions = { latestScore: async () => 8 };
    try {
      bid = 3996;
      await step();
      at(12);
      bid = 3993;
      await step();
      bid = 3994.5; // bounced 1.5 off the low, Fusion agrees
      await step();
      expect(placeOrder).toHaveBeenCalledTimes(1);
      expect(exec).toMatchObject({ lossGuardAi: true, entryPrice: 3994.8, currentStopLoss: 3991.8 });
    } finally {
      pp.lossGuard = before;
      delete pp.reEntrySlBySymbol;
    }
  });

  it('a dip back to the level restarts the re-entry wait', async () => {
    bid = 3996;
    await step();
    at(12);
    bid = 3998;
    await step(); // back since 12 s
    at(18);
    bid = 3997;
    await step(); // dipped: reset
    at(24);
    bid = 3998;
    await step(); // back since 24 s
    expect(placeOrder).not.toHaveBeenCalled();
    at(35);
    await step();
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the broker SL is already at the exit level or better', async () => {
    openPositions[0].stopLoss = 4000;
    bid = 3995;
    await step();
    expect(closePosition).not.toHaveBeenCalled();
  });

  it('never retries a re-entry that failed: the guard stops and the owner is told', async () => {
    placeOrder.mockRejectedValueOnce(new Error('timeout waiting for broker'));
    bid = 3996;
    await step();
    at(12);
    bid = 3998;
    await step();
    at(25);
    await step();
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(exec.profitProtectPhase).toBe('COMPLETE');
    expect(exec.lossGuardDone).toBe(true);
    expect(exec.lossGuardLastError).toContain('timeout');
    at(40);
    await step();
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(notifyOwner.mock.calls.some(([, n]) => String(n.title).includes('re-entry failed'))).toBe(true);
  });

  it('stays off when the loss guard is disabled', async () => {
    link.autoTradeAccounts[0].profitProtect.lossGuard.enabled = false;
    try {
      bid = 3995;
      await step();
      expect(closePosition).not.toHaveBeenCalled();
    } finally {
      link.autoTradeAccounts[0].profitProtect.lossGuard.enabled = true;
    }
  });
});
