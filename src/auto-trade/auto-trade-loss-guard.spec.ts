jest.mock('@nestjs/common', () => {
  class HttpException extends Error {}
  return {
    ...jest.requireActual('@nestjs/common'),
    Injectable: () => (target: Function) => target,
    Logger: class Logger { log() {} warn() {} debug() {} error() {} },
    NotFoundException: class NotFoundException extends HttpException {},
    ConflictException: class ConflictException extends HttpException {},
    BadRequestException: class BadRequestException extends HttpException {},
    BadGatewayException: class BadGatewayException extends HttpException {},
    ServiceUnavailableException: class ServiceUnavailableException extends HttpException {},
  };
});
jest.mock('@nestjs/mongoose', () => ({
  ...jest.requireActual('@nestjs/mongoose'),
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }));

import { Types } from 'mongoose';
import { AutoTradeService } from './auto-trade.service';
import type { ManagedTradePlan } from './auto-trade-trailing.util';

type Svc = {
  lossGuardEligible: (s: unknown, n: number) => boolean;
  lossGuardMaybeExit: (s: unknown, p: unknown, plan: ManagedTradePlan, mark: number) => Promise<boolean>;
  tryReentry: (s: unknown, a: unknown, ask: number, bid: number, r: unknown) => Promise<boolean>;
};

describe('auto-trade loss guard', () => {
  const t0 = new Date('2026-12-14T10:00:00Z').getTime();
  const at = (sec: number) => jest.setSystemTime(t0 + sec * 1000);
  let svc: Svc;
  let session: Record<string, any>;
  let closePosition: jest.Mock;
  let placeSmcOrder: jest.Mock;
  let recordClose: jest.Mock;
  let modifyOrder: jest.Mock;
  let live: { ticket: number; priceOpen: number; stopLoss: number; volume: number };
  const plan: ManagedTradePlan = {
    ticket: 111,
    side: 'BUY',
    entryPrice: 4000,
    stopLoss: 3990,
    baselineStopLoss: 3990,
    takeProfit1: 4010,
    takeProfit2: 4020,
    takeProfit3: 4030,
    trailStage: 0,
  };

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    at(0);
    closePosition = jest.fn(async () => undefined);
    recordClose = jest.fn(async () => undefined);
    live = { ticket: 222, priceOpen: 3998.3, stopLoss: 3990, volume: 0.1 };
    modifyOrder = jest.fn(async (_o: string, _a: string, i: { stopLoss: number }) => { live.stopLoss = i.stopLoss; });
    placeSmcOrder = jest.fn(async (s: Record<string, any>) => {
      s.lastOrderTicket = 222;
      return { ok: true, fill: 3998.3, ticket: 222 };
    });
    const instance = Object.create(AutoTradeService.prototype) as Record<string, unknown>;
    Object.assign(instance, {
      brokerAccounts: { closePosition, modifyOrder, listOpenPositions: async () => ({ positions: [{ ...live }] }) },
      syncBrokerStops: jest.fn(),
      journal: { recordClose },
      pushNotify: { notifyOwner: jest.fn() },
      syncRangeTradeClose: jest.fn(),
      appendLog: jest.fn(),
      placeSmcOrder,
      usesDbOnlyTakeProfits: () => false,
      isDuplicateTelegramAlert: () => false,
    });
    svc = instance as unknown as Svc;
    session = {
      _id: new Types.ObjectId(),
      ownerId: new Types.ObjectId(),
      accountId: new Types.ObjectId(),
      symbol: 'XAUUSD',
      strategyId: 'EMA_200_CROSS',
      volume: 0.1,
      lossGuardEnabled: true,
      lossGuardBufferPips: 30,
      lossGuardReEntryDelaySec: 10,
      managedTickets: [111],
      managedTradePlans: [plan],
      markModified: jest.fn(),
    };
  });

  afterEach(() => jest.useRealTimers());

  it('is only eligible when enabled on a single-position, non-basket session', () => {
    expect(svc.lossGuardEligible(session, 1)).toBe(true);
    expect(svc.lossGuardEligible(session, 2)).toBe(false);
    expect(svc.lossGuardEligible({ ...session, lossGuardEnabled: false }, 1)).toBe(false);
    expect(svc.lossGuardEligible({ ...session, strategyId: 'ZONE_BASKET' }, 1)).toBe(false);
  });

  it('exits at 3997, re-enters with the original SL after the delay, and ends at the original SL', async () => {
    const position = { ticket: 111, side: 'BUY' as const, volume: 0.1, stopLoss: 3990 };
    expect(await svc.lossGuardMaybeExit(session, position, plan, 3997.5)).toBe(false);
    expect(await svc.lossGuardMaybeExit(session, position, session.managedTradePlans[0], 3996.9)).toBe(true);
    expect(closePosition).toHaveBeenCalledWith(String(session.ownerId), String(session.accountId), { ticket: 111, volume: 0, slippage: 30 });
    expect(recordClose.mock.calls[0][0]).toMatchObject({ exitReason: 'LOSS_GUARD', ticket: 111 });
    expect(session.managedTradePlans).toHaveLength(0);
    expect(session.reentryWatch).toMatchObject({ source: 'loss_guard', lossGuard: { exitPrice: 3997, stopLoss: 3990, cycles: 0 } });

    at(3);
    expect(await svc.tryReentry(session, {}, 3998.3, 3998, {})).toBe(false);
    at(14);
    expect(await svc.tryReentry(session, {}, 3998.5, 3998.2, {})).toBe(true);
    expect(placeSmcOrder).toHaveBeenCalledTimes(1);
    expect(placeSmcOrder.mock.calls[0].slice(1, 4)).toEqual(['BUY', 3998.5, 3990]);
    expect(session.reentryWatch).toBeUndefined();
    expect(session.managedTradePlans[0]).toMatchObject({ ticket: 222, stopLoss: 3990, lossGuardExitPrice: 3997, lossGuardStopLoss: 3990, lossGuardCycles: 1 });

    // Second dip keeps the same level; then a touch of the original SL ends the guard.
    expect(await svc.lossGuardMaybeExit(session, { ticket: 222, side: 'BUY', volume: 0.1, stopLoss: 3990 }, session.managedTradePlans[0], 3996)).toBe(true);
    expect(session.reentryWatch.lossGuard.cycles).toBe(1);
    at(40);
    expect(await svc.tryReentry(session, {}, 3990.3, 3990, {})).toBe(false);
    expect(session.reentryWatch).toBeUndefined();
    expect(placeSmcOrder).toHaveBeenCalledTimes(1);
  });

  it('profit-protect re-entry: SL is the set distance from the real fill, and waits when the spread is too wide', async () => {
    const watch = {
      side: 'BUY', entryPrice: 4010, symbol: 'XAUUSD', stopLoss: 4005, source: 'profit_protect',
      takeProfit: 4030, takeProfit1: 4015, takeProfit2: 4020, takeProfit3: 4030,
    };
    session.reentryWatch = watch;
    expect(await svc.tryReentry(session, {}, 4010, 4007, {})).toBe(false); // spread 3, SL 5
    expect(placeSmcOrder).not.toHaveBeenCalled();
    expect(session.reentryWatch).toBe(watch);

    live = { ticket: 222, priceOpen: 4010.3, stopLoss: 4004.9, volume: 0.1 }; // asked 4009.9, filled 4010.3
    const reentry = svc.tryReentry(session, {}, 4009.9, 4009.6, {});
    await jest.advanceTimersByTimeAsync(3000);
    expect(await reentry).toBe(true);
    expect(placeSmcOrder.mock.calls[0].slice(1, 4)).toEqual(['BUY', 4009.9, 4004.9]);
    expect(live.stopLoss).toBe(4005.3);
    expect(session.managedTradePlans.find((p: ManagedTradePlan) => p.ticket === 222)).toMatchObject({ entryPrice: 4010.3, stopLoss: 4005.3 });
  });

  it('does not exit when the broker SL is already at the level or better', async () => {
    expect(await svc.lossGuardMaybeExit(session, { ticket: 111, side: 'BUY', volume: 0.1, stopLoss: 4000 }, plan, 3995)).toBe(false);
    expect(closePosition).not.toHaveBeenCalled();
  });

  it('a failed re-entry clears the watch and is not retried', async () => {
    placeSmcOrder.mockResolvedValueOnce({ ok: false });
    await svc.lossGuardMaybeExit(session, { ticket: 111, side: 'BUY', volume: 0.1, stopLoss: 3990 }, plan, 3996);
    at(3);
    await svc.tryReentry(session, {}, 3998.3, 3998, {});
    at(14);
    expect(await svc.tryReentry(session, {}, 3998.3, 3998, {})).toBe(false);
    expect(session.reentryWatch).toBeUndefined();
    at(30);
    await svc.tryReentry(session, {}, 3998.3, 3998, {});
    expect(placeSmcOrder).toHaveBeenCalledTimes(1);
  });
});
