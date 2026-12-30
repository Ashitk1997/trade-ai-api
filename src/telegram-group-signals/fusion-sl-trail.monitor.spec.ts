import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { PushNotificationService } from '../notifications/push-notification.service';
import { fusionAiProfitProtect } from '../fusion-agent/common/fusion-ai-profit-protect';
import { TelegramProfitProtectMonitor } from './telegram-profit-protect.monitor';

jest.mock('@nestjs/mongoose', () => ({ ...jest.requireActual('@nestjs/mongoose'), InjectModel: () => () => undefined }));
jest.mock('@nestjs/common', () => ({
  ...jest.requireActual('@nestjs/common'),
  Injectable: () => (target: object) => target,
  Logger: class { log() {} warn() {} },
}));
jest.mock('../brokers/broker-account.service', () => ({ BrokerAccountService: class {} }));
jest.mock('../notifications/push-notification.service', () => ({ PushNotificationService: class {} }));

/** SL trail of Fusion AI Agent trades: half off at TP1, SL of the rest at the entry, last target at the broker. */
describe('Fusion SL trail', () => {
  const accountId = new Types.ObjectId();
  const t0 = Date.UTC(2026, 11, 30, 10);
  let bid: number;
  let pos: Record<string, any>;
  let exec: Record<string, any>;
  let closePosition: jest.Mock;
  let modifyOrder: jest.Mock;
  let notifyOwner: jest.Mock;
  let run: (slTrail?: boolean) => Promise<void>;

  const setup = (lots: number, side: 'BUY' | 'SELL' = 'BUY', protect: Record<string, unknown> = {}) => {
    const dir = side === 'BUY' ? 1 : -1;
    pos = { ticket: 7, symbol: 'XAUUSD', side, volume: lots, priceOpen: 4000, stopLoss: 4000 - 10 * dir, takeProfit: 4000 + 30 * dir };
    exec = { accountId, tradeTicket: 7, tradePending: false, entryPrice: 4000 };
    bid = 4000;
    closePosition = jest.fn(async (_o: string, _a: string, input: { volume: number }) => { pos.volume = Math.round((input.volume ? pos.volume - input.volume : 0) * 100) / 100; });
    modifyOrder = jest.fn(async (_o: string, _a: string, input: { stopLoss: number }) => { pos.stopLoss = input.stopLoss; });
    notifyOwner = jest.fn();
    const brokers = Object.assign(Object.create(BrokerAccountService.prototype), {
      symbolQuote: async () => ({ bid, ask: bid }),
      listOpenPositions: async () => ({ positions: pos.volume > 0 ? [{ ...pos }] : [] }),
      resolveBrokerSymbol: async (_o: string, _a: string, symbol: string) => symbol,
      closePosition, modifyOrder,
    });
    const monitor = new TelegramProfitProtectMonitor(
      brokers, Object.assign(Object.create(PushNotificationService.prototype), { notifyOwner }),
      Object.create(Model), Object.create(Model), Object.create(Model), Object.create(Model),
    );
    const targets = [{ accountId: String(accountId), volume: lots, profitProtect: fusionAiProfitProtect(protect) }];
    run = (slTrail = true) => (monitor as any).runSignalRows('owner', {}, [{
      _id: 'a1', messageId: 1, slTrail, tradeExecutions: [exec], save: async () => undefined,
      payload: { symbol: 'XAUUSD', direction: side, stopLoss: pos.stopLoss, targets: [10, 20, 30].map((d, i) => ({ target: i + 1, price: 4000 + d * dir })) },
    }], targets);
  };

  beforeEach(() => jest.useFakeTimers({ now: t0 }));
  afterEach(() => jest.useRealTimers());

  it.each(['BUY', 'SELL'] as const)('%s: at TP1 closes half and moves the SL to the entry, once, and keeps the target', async (side) => {
    setup(0.1, side);
    const at = (points: number) => { bid = 4000 + points * (side === 'BUY' ? 1 : -1); };
    at(9);
    await run();
    at(3); // The profit booking would sell here (half the risk reached, then a big step back).
    await run();
    expect(closePosition).not.toHaveBeenCalled();
    at(10);
    await run();
    expect(closePosition).toHaveBeenCalledWith('owner', String(accountId), { ticket: 7, volume: 0.05, slippage: 30 });
    expect(modifyOrder).toHaveBeenCalledWith('owner', String(accountId), { ticket: 7, stopLoss: 4000, takeProfit: pos.takeProfit });
    at(21);
    await run();
    at(4);
    await run();
    expect(closePosition).toHaveBeenCalledTimes(1);
    expect(modifyOrder).toHaveBeenCalledTimes(1);
    expect(notifyOwner).toHaveBeenCalledTimes(1);
  });

  it('holds 0.01 whole and only moves its SL', async () => {
    setup(0.01);
    bid = 4010;
    await run();
    expect(closePosition).not.toHaveBeenCalled();
    expect(modifyOrder).toHaveBeenCalledTimes(1);
    expect(pos).toMatchObject({ volume: 0.01, stopLoss: 4000 });
  });

  it('works with the profit protection switched off', async () => {
    setup(0.1, 'BUY', { enabled: false });
    bid = 4010;
    await run();
    expect(pos).toMatchObject({ volume: 0.05, stopLoss: 4000 });
  });

  it('switch off: TP1 closes 25% as before and the SL stays', async () => {
    setup(0.1);
    bid = 4010;
    await run(false);
    expect(closePosition.mock.calls[0][2]).toMatchObject({ volume: 0.03 });
    expect(modifyOrder).not.toHaveBeenCalled();
  });

  it('profit protection off when opened: nothing is booked, only the broker SL and TP end the trade', async () => {
    setup(0.1, 'BUY', { enabled: false });
    exec.profitProtectOff = true;
    for (const price of [4009, 4003, 4010, 4021, 4004]) { bid = price; await run(false); }
    expect(closePosition).not.toHaveBeenCalled();
    expect(modifyOrder).not.toHaveBeenCalled();
  });

  it('profit protection switched off later: a running trade without a TP is still booked, but not entered again', async () => {
    setup(0.01, 'BUY', { enabled: false, reEntryEnabled: true });
    bid = 4009;
    await run(false);
    bid = 4003;
    await run(false);
    expect(closePosition).toHaveBeenCalledTimes(1);
    expect(exec.profitProtectPhase).toBe('COMPLETE');
  });

  it('profit protection switched on later leaves a trade opened without it alone', async () => {
    setup(0.1);
    exec.profitProtectOff = true;
    for (const price of [4009, 4003, 4010]) { bid = price; await run(false); }
    expect(closePosition).not.toHaveBeenCalled();
  });

  it('does not close a second half when the answer of the first close was lost', async () => {
    setup(0.1);
    closePosition.mockImplementationOnce(async () => { pos.volume = 0.05; throw new Error('timeout'); });
    bid = 4010;
    await run();
    expect(pos.stopLoss).toBe(4000); // The SL does not wait for the close.
    jest.setSystemTime(t0 + 1_000);
    await run();
    expect(closePosition).toHaveBeenCalledTimes(1);
    jest.setSystemTime(t0 + 7_000);
    await run();
    expect(closePosition).toHaveBeenCalledTimes(1);
    expect(exec.ladderTp1ClosedAt).toBeDefined();
  });

  it('tries the SL again when the broker refused it, and closes when the price is already back at the entry', async () => {
    setup(0.1);
    modifyOrder.mockRejectedValue(new Error('invalid stops'));
    bid = 4010;
    await run();
    bid = 4005;
    await run();
    expect(modifyOrder).toHaveBeenCalledTimes(2);
    bid = 3999.9;
    await run();
    expect(closePosition).toHaveBeenLastCalledWith('owner', String(accountId), { ticket: 7, volume: 0, slippage: 30 });
    expect(exec).toMatchObject({ profitProtectPhase: 'COMPLETE', lastExitKind: 'BREAKEVEN' });
  });

  it('leaves the loss guard as it is: it still exits before the SL, and nothing after TP1', async () => {
    setup(0.1, 'BUY', { lossGuard: { enabled: true, bufferPips: 30, reEntryDelaySec: 10 } });
    bid = 3996.9;
    await run();
    expect(exec.lastExitKind).toBe('LOSS_GUARD');
  });
});
