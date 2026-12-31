jest.mock('@nestjs/common', () => ({
  ...jest.requireActual('@nestjs/common'),
  Injectable: () => (target: unknown) => target,
  Optional: () => () => undefined,
  Logger: class {
    log = jest.fn();
    warn = jest.fn();
    error = jest.fn();
  },
}));
jest.mock('@nestjs/mongoose', () => ({ InjectModel: () => () => undefined }));
jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../brokers/broker-account.service', () => ({ BrokerAccountService: class {} }));
jest.mock('../notifications/push-notification.service', () => ({ PushNotificationService: class {} }));
jest.mock('./telegram-group-signal-notifier.service', () => ({ TelegramGroupSignalNotifierService: class {} }));
jest.mock('./schemas/telegram-user-link.schema', () => ({ TelegramUserLink: class {} }));
jest.mock('./schemas/telegram-ingested-signal.schema', () => ({ TelegramIngestedSignal: class {} }));
jest.mock('./telegram-order-intent.service', () => ({ TelegramOrderIntentService: class {} }));

import { Types } from 'mongoose';
import { TelegramGroupSignalExecutionService } from './telegram-group-signal-execution.service';
import { parseTelegramGroupSignal } from './parse-telegram-group-signal.util';
import { MetaRpcUnknownOutcomeError } from '../brokers/metarpc.types';

const ownerId = new Types.ObjectId().toString();
const accountId = new Types.ObjectId().toString();
const trace = { groupId: '-1001', messageId: 10 };

function signal(side: 'BUY' | 'SELL') {
  const parsed = parseTelegramGroupSignal({
    text: `XAUUSD ${side} 4000`,
    groupId: trace.groupId,
    groupName: 'Signals',
    messageId: trace.messageId,
    senderId: '1',
    messageTimestamp: 1,
    ingestKind: 'live',
    allowEntryOnly: true,
  });
  if ('rejected' in parsed) throw new Error(parsed.reason);
  return parsed;
}

describe('Telegram Smart Order execution', () => {
  const link = {
    autoTradeEnabled: true,
    smartOrderEnabled: true,
    autoTradeAccounts: [{ accountId: new Types.ObjectId(accountId), volume: 0.01 }],
    autoTradeEntryTolerancePoints: 3,
    smartOrders: [
      { accountId: new Types.ObjectId(accountId), volume: 0.01, stopLossPoints: 5, takeProfitPoints: 10 },
      { accountId: new Types.ObjectId(accountId), volume: 0.02, stopLossPoints: 7, takeProfitPoints: 20 },
    ],
  };
  const exec = jest.fn(async () => undefined);
  const records = { findOneAndUpdate: jest.fn(() => ({ exec })) };
  const links = {
    findOne: jest.fn(() => ({ exec: async () => link })),
    updateOne: jest.fn(() => ({ exec })),
  };
  const brokers = {
    resolveBrokerSymbol: jest.fn(async (_owner: string, _account: string, symbol: string) => symbol),
    recoverOrderByComment: jest.fn(async (): Promise<{ ticket: number; pending: boolean } | undefined> => undefined),
    symbolConfig: jest.fn(async () => ({})),
    requireHedgingAccount: jest.fn(async () => undefined),
    reconcileSession: jest.fn(async () => ({ connectionStatus: 'CONNECTED', terminalId: 'terminal' })),
    symbolQuote: jest.fn(async () => ({ bid: 3999.8, ask: 4000 })),
    placeOrder: jest.fn(async () => ({ execution: { order: 123 } })),
    listOpenPositions: jest.fn(async () => ({ positions: [] })),
  };
  const push = { notifyOwner: jest.fn() };
  const tgNotifier = { maybeNotifyAutoTradeFailed: jest.fn() };
  const service = new TelegramGroupSignalExecutionService(
    brokers as never, push as never, tgNotifier as never, links as never, records as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    link.smartOrderEnabled = true;
    link.smartOrders[0].takeProfitPoints = 10;
    brokers.requireHedgingAccount.mockResolvedValue(undefined);
    brokers.symbolQuote.mockResolvedValue({ bid: 3999.8, ask: 4000 });
    brokers.placeOrder.mockResolvedValue({ execution: { order: 123 } });
  });

  it.each([
    ['BUY', 3995, 4010, 3993, 4020],
    ['SELL', 4005, 3990, 4007, 3980],
  ] as const)('places multiple %s orders using configured lots and levels', async (side, sl1, tp1, sl2, tp2) => {
    await service.maybeExecuteLive(ownerId, signal(side), trace);
    expect(brokers.placeOrder).toHaveBeenCalledTimes(2);
    expect(brokers.placeOrder).toHaveBeenNthCalledWith(1, ownerId, accountId,
      expect.objectContaining({ volume: 0.01, stopLoss: sl1, takeProfit: tp1 }));
    expect(brokers.placeOrder).toHaveBeenNthCalledWith(2, ownerId, accountId,
      expect.objectContaining({ volume: 0.02, stopLoss: sl2, takeProfit: tp2 }));
    expect(records.findOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ tradeExecutions: expect.arrayContaining([
        expect.objectContaining({ smartStopLoss: sl1, smartTakeProfit: tp1, smartVolume: 0.01 }),
      ]) }),
      expect.any(Object),
    );
  });

  it('does not place orders when the account is netting or cannot be verified', async () => {
    brokers.requireHedgingAccount.mockRejectedValue(new Error('Hedging required'));
    await service.maybeExecuteLive(ownerId, signal('BUY'), trace);
    expect(brokers.placeOrder).not.toHaveBeenCalled();
    expect(records.findOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object), expect.objectContaining({ tradeExecutionError: 'Hedging required' }), expect.any(Object),
    );
  });

  it('does not fall back to an entry plan when the quote fails', async () => {
    brokers.symbolQuote.mockRejectedValue(new Error('quote failed'));
    await service.maybeExecuteLive(ownerId, signal('BUY'), trace);
    expect(brokers.placeOrder).not.toHaveBeenCalled();
  });

  it('uses the existing pending-order plan when the signal entry is far from market', async () => {
    brokers.symbolQuote.mockResolvedValue({ bid: 4009, ask: 4010 });
    await service.maybeExecuteLive(ownerId, signal('BUY'), trace);
    expect(brokers.placeOrder).toHaveBeenCalledWith(
      ownerId, accountId, expect.objectContaining({ orderType: 'BUY_LIMIT', price: 4000 }),
    );
  });

  describe('the broker refuses the price', () => {
    const refused = new Error('MetaRPC rejected the request | OrderSend code: 10015 String code: TRADE_RETCODE_INVALID_PRICE');
    const target = { accountId, volume: 0.01 } as never;
    const place = (retryInvalidPrice?: boolean) => service.executeWithTargets(
      ownerId, { ...signal('BUY'), stopLoss: 3990 }, [target], { ...trace, omitTakeProfit: true, tolerancePoints: 3, retryInvalidPrice },
    );
    const types = () => (brokers.placeOrder.mock.calls as unknown as Array<[string, string, { orderType: string }]>).map((call) => call[2].orderType);

    it('plans the order again on a fresh quote', async () => {
      brokers.symbolQuote.mockResolvedValueOnce({ bid: 3994.8, ask: 3995 }).mockResolvedValue({ bid: 4000.8, ask: 4001 });
      brokers.placeOrder.mockRejectedValueOnce(refused);
      expect((await place(true)).executions).toMatchObject([{ tradeTicket: 123, tradePending: false }]);
      expect(types()).toEqual(['BUY_STOP', 'MARKET_BUY']);
    });

    it('gives up after two more tries, and tries once when not asked to repeat', async () => {
      brokers.placeOrder.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
      expect(await place(true)).toMatchObject({ executions: [], error: expect.stringContaining('10015') });
      expect(types()).toHaveLength(3);
      brokers.placeOrder.mockClear();
      brokers.placeOrder.mockRejectedValueOnce(refused);
      expect((await place()).executions).toEqual([]);
      expect(types()).toHaveLength(1);
    });

    it('does not send again after another refusal', async () => {
      brokers.placeOrder.mockRejectedValueOnce(new Error('TRADE_RETCODE_NO_MONEY'));
      expect((await place(true)).executions).toEqual([]);
      expect(types()).toHaveLength(1);
    });
  });

  it('records an error if one of several orders fails', async () => {
    brokers.placeOrder.mockRejectedValueOnce(new Error('order rejected'));
    await service.maybeExecuteLive(ownerId, signal('BUY'), trace);
    expect(records.findOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ tradeExecutionError: expect.stringContaining('order rejected') }),
      expect.any(Object),
    );
  });

  it('skips a market order whose TP is already behind the live price', async () => {
    link.smartOrders[0].takeProfitPoints = 2;
    brokers.symbolQuote.mockResolvedValue({ bid: 4002.8, ask: 4003 });
    await service.maybeExecuteLive(ownerId, signal('BUY'), trace);
    expect(brokers.placeOrder).toHaveBeenCalledTimes(1);
    expect(brokers.placeOrder).toHaveBeenCalledWith(
      ownerId, accountId, expect.objectContaining({ volume: 0.02, takeProfit: 4020 }),
    );
    expect(records.findOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ tradeExecutionError: expect.stringContaining('outside configured SL/TP') }),
      expect.any(Object),
    );
  });

  it('keeps the normal signal SL and TP when Smart Order is off', async () => {
    link.smartOrderEnabled = false;
    const normal = {
      ...signal('BUY'),
      stopLoss: 3990,
      targets: [{ target: 1, price: 4025 }],
    };
    await service.maybeExecuteLive(ownerId, normal, trace);
    expect(brokers.placeOrder).toHaveBeenCalledTimes(1);
    expect(brokers.requireHedgingAccount).not.toHaveBeenCalled();
    expect(brokers.placeOrder).toHaveBeenCalledWith(
      ownerId, accountId, expect.objectContaining({ volume: 0.01, stopLoss: 3990, takeProfit: 4025 }),
    );
  });

  it('recovers the ticket after an unknown order outcome without resending', async () => {
    link.smartOrderEnabled = false;
    service.recoveryDelayMs = 0;
    brokers.placeOrder.mockRejectedValueOnce(new MetaRpcUnknownOutcomeError('/OrderSend'));
    brokers.recoverOrderByComment.mockResolvedValueOnce({ ticket: 777, pending: false });
    const normal = { ...signal('BUY'), stopLoss: 3990, targets: [{ target: 1, price: 4025 }] };
    await service.maybeExecuteLive(ownerId, normal, trace);
    expect(brokers.placeOrder).toHaveBeenCalledTimes(1);
    expect(brokers.recoverOrderByComment).toHaveBeenCalledWith(ownerId, accountId, expect.objectContaining({
      comment: `TG-${trace.messageId}`, symbol: 'XAUUSD', side: 'BUY', volume: 0.01,
    }));
    const update = records.findOneAndUpdate.mock.calls.find((call: unknown[]) => JSON.stringify(call).includes('777'));
    expect(update).toBeDefined();
  });

  it('reports an unknown outcome and does not resend when no matching order exists', async () => {
    link.smartOrderEnabled = false;
    service.recoveryDelayMs = 0;
    brokers.placeOrder.mockRejectedValueOnce(new MetaRpcUnknownOutcomeError('/OrderSend'));
    brokers.recoverOrderByComment.mockResolvedValueOnce(undefined);
    const normal = { ...signal('BUY'), stopLoss: 3990, targets: [{ target: 1, price: 4025 }] };
    await service.maybeExecuteLive(ownerId, normal, trace);
    expect(brokers.placeOrder).toHaveBeenCalledTimes(1);
    const errorWrite = records.findOneAndUpdate.mock.calls.find((call: unknown[]) => JSON.stringify(call).includes('Order outcome unknown'));
    expect(errorWrite).toBeDefined();
  });

  it('quotes and orders with the account\'s broker symbol when a mapping is configured', async () => {
    link.smartOrderEnabled = false;
    brokers.resolveBrokerSymbol.mockResolvedValue('XAUUSDm');
    const normal = { ...signal('BUY'), stopLoss: 3990, targets: [{ target: 1, price: 4025 }] };
    await service.maybeExecuteLive(ownerId, normal, trace);
    expect(brokers.resolveBrokerSymbol).toHaveBeenCalledWith(ownerId, accountId, 'XAUUSD');
    expect(brokers.symbolQuote).toHaveBeenCalledWith(ownerId, accountId, 'XAUUSDm');
    expect(brokers.placeOrder).toHaveBeenCalledWith(ownerId, accountId, expect.objectContaining({ symbol: 'XAUUSDm' }));
    brokers.resolveBrokerSymbol.mockImplementation(async (_o: string, _a: string, symbol: string) => symbol);
  });
});

describe('Telegram order intents (TELEGRAM_ORDER_INTENTS)', () => {
  const link = {
    autoTradeEnabled: true,
    smartOrderEnabled: false,
    autoTradeAccounts: [{ accountId: new Types.ObjectId(accountId), volume: 0.01 }],
    autoTradeEntryTolerancePoints: 3,
  };
  const exec = jest.fn(async () => undefined);
  const records = { findOneAndUpdate: jest.fn(() => ({ exec })) };
  const links = { findOne: jest.fn(() => ({ exec: async () => link })), updateOne: jest.fn(() => ({ exec })) };
  const brokers = {
    resolveBrokerSymbol: jest.fn(async (_o: string, _a: string, symbol: string) => symbol),
    recoverOrderByComment: jest.fn(async (): Promise<{ ticket: number; pending: boolean } | undefined> => undefined),
    reconcileSession: jest.fn(async () => ({ connectionStatus: 'CONNECTED', terminalId: 'terminal' })),
    symbolQuote: jest.fn(async () => ({ bid: 3999.8, ask: 4000 })),
    placeOrder: jest.fn(async () => ({ execution: { order: 123 } })),
    listOpenPositions: jest.fn(async () => ({ positions: [] })),
  };
  const intents = {
    enabled: jest.fn(() => true),
    begin: jest.fn(async (): Promise<
      { status: 'started'; id: string } | { status: 'duplicate' } | { status: 'error'; message: string }
    > => ({ status: 'started', id: 'intent-1' })),
    settle: jest.fn(async () => undefined),
  };
  const service = new TelegramGroupSignalExecutionService(
    brokers as never, { notifyOwner: jest.fn() } as never, { maybeNotifyAutoTradeFailed: jest.fn() } as never,
    links as never, records as never, undefined, undefined, intents as never,
  );
  service.recoveryDelayMs = 0;
  const normal = () => ({ ...signal('BUY'), stopLoss: 3990, targets: [{ target: 1, price: 4025 }] });

  beforeEach(() => {
    jest.clearAllMocks();
    intents.enabled.mockReturnValue(true);
    intents.begin.mockResolvedValue({ status: 'started', id: 'intent-1' });
    brokers.placeOrder.mockResolvedValue({ execution: { order: 123 } });
  });

  it('records the intent before sending and settles it with the ticket', async () => {
    await service.maybeExecuteLive(ownerId, normal(), trace);
    expect(intents.begin).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, accountId, groupId: trace.groupId, messageId: trace.messageId, leg: 'signal', occurrence: 1,
      comment: `TG-${trace.messageId}`, symbol: 'XAUUSD', side: 'BUY', volume: 0.01,
    }));
    expect(intents.begin.mock.invocationCallOrder[0]).toBeLessThan(brokers.placeOrder.mock.invocationCallOrder[0]!);
    expect(intents.settle).toHaveBeenCalledWith('intent-1', { state: 'placed', ticket: 123, pending: false });
  });

  it('does not send when the same order was already attempted', async () => {
    intents.begin.mockResolvedValueOnce({ status: 'duplicate' });
    await service.maybeExecuteLive(ownerId, normal(), trace);
    expect(brokers.placeOrder).not.toHaveBeenCalled();
    const errorWrite = records.findOneAndUpdate.mock.calls.find((call: unknown[]) => JSON.stringify(call).includes('already attempted'));
    expect(errorWrite).toBeDefined();
  });

  it('does not send when the intent cannot be recorded', async () => {
    intents.begin.mockResolvedValueOnce({ status: 'error', message: 'db down' });
    await service.maybeExecuteLive(ownerId, normal(), trace);
    expect(brokers.placeOrder).not.toHaveBeenCalled();
  });

  it('settles as failed when the broker rejects the order', async () => {
    brokers.placeOrder.mockRejectedValueOnce(new Error('The broker rejected the order (10019).'));
    await service.maybeExecuteLive(ownerId, normal(), trace);
    expect(intents.settle).toHaveBeenCalledWith('intent-1', expect.objectContaining({ state: 'failed' }));
  });

  it('settles as recovered or unknown after an unknown outcome, and never resends', async () => {
    brokers.placeOrder.mockRejectedValueOnce(new MetaRpcUnknownOutcomeError('/OrderSend'));
    brokers.recoverOrderByComment.mockResolvedValueOnce({ ticket: 555, pending: true });
    await service.maybeExecuteLive(ownerId, normal(), trace);
    expect(intents.settle).toHaveBeenCalledWith('intent-1', { state: 'recovered', ticket: 555, pending: true });
    expect(intents.settle).toHaveBeenCalledTimes(1);

    jest.clearAllMocks();
    intents.begin.mockResolvedValue({ status: 'started', id: 'intent-2' });
    brokers.placeOrder.mockRejectedValueOnce(new MetaRpcUnknownOutcomeError('/OrderSend'));
    brokers.recoverOrderByComment.mockResolvedValueOnce(undefined);
    await service.maybeExecuteLive(ownerId, normal(), trace);
    expect(brokers.placeOrder).toHaveBeenCalledTimes(1);
    expect(intents.settle).toHaveBeenCalledWith('intent-2', expect.objectContaining({ state: 'unknown' }));
  });

  it('changes nothing when the flag is off', async () => {
    intents.enabled.mockReturnValue(false);
    await service.maybeExecuteLive(ownerId, normal(), trace);
    expect(intents.begin).not.toHaveBeenCalled();
    expect(brokers.placeOrder).toHaveBeenCalledTimes(1);
  });
});
