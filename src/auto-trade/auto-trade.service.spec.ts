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

describe('auto-trade order', () => {
  it('sends one broker order for a new AI Momentum signal, and no paper job', async () => {
    const ownerId = new Types.ObjectId();
    const accountId = new Types.ObjectId();
    const session = {
      _id: new Types.ObjectId(),
      ownerId,
      accountId,
      enabled: true,
      symbol: 'XAUUSD',
      volume: 0.1,
      strategyId: 'AI_MOMENTUM' as const,
      strategyParams: { movePercent: 0.05 },
      timeframe: 5,
      movePercent: 0.05,
      referenceAsk: 100,
      enableTargetTrailing: false,
      stopLossPoints: 10,
      takeProfitPoints: 20,
      takeProfit2Points: 40,
      trailBufferPoints: 2,
      managedTickets: [] as number[],
      managedTradePlans: [] as unknown[],
      tradesToday: 0,
      lastPaperSignal: undefined as 'BUY' | 'SELL' | undefined,
      activityLog: [] as Array<{ kind: string; message: string }>,
      async save() { return this; },
    };
    // 300 quiet M5 candles, one that jumps 1% and the one just opened (a Tuesday).
    const start = Date.parse('2026-03-03T10:00:00Z') / 1000;
    const candles = Array.from({ length: 302 }, (_, i) => {
      const open = i === 301 ? 101 : 100;
      const close = i >= 300 ? 101 : 100;
      return { time: start - (301 - i) * 300, open, high: close + 0.2, low: open - 0.2, close };
    });
    const clock = jest.spyOn(Date, 'now').mockReturnValue((start + 5) * 1000);
    const placeOrder = jest.fn(async (..._args: unknown[]) => ({ execution: { order: 77, price: 101 } }));
    const orderSend = jest.fn();
    const submit = jest.fn();
    const telegram = {
      isConfigured: () => false,
      supportsStrategy: () => false,
      resolveChatId: () => '',
      notifySignal: jest.fn(),
      evaluateThreadHits: () => [],
      markThreadNotified: (thread: unknown) => thread,
      notifyTargetHit: jest.fn(),
    };
    const rangeTrading = {
      persistBarProcessing: jest.fn(),
      syncConfigFromAutoTrade: jest.fn(),
      recordOpenTrade: jest.fn(),
    };
    const zoneBasket = {
      syncConfigFromAutoTrade: jest.fn(),
      reconcileOpenTrades: jest.fn(),
    };
    const candlePattern = {
      syncConfigFromAutoTrade: jest.fn(),
      reconcileOpenTrades: jest.fn(),
    };
    const brokerSync = {
      pauseForBrokerDisconnect: jest.fn(),
      stopOtherSessionsForOwner: jest.fn(),
      clearResumeIntent: jest.fn(),
    };
    const service = new AutoTradeService(
      { findById: () => ({ exec: async () => session }) } as never,
      { findOne: () => ({ exec: async () => ({ platform: 'MT5', connectionStatus: 'CONNECTED', terminalId: 'terminal-1' }) }) } as never,
      { findOwnedAccount: async () => ({ platform: 'MT5', connectionStatus: 'CONNECTED', terminalId: 'terminal-1' }), placeOrder } as never,
      {
        symbolInfoTick: async () => ({ bid: 100.5, ask: 101 }),
        priceHistory: async () => candles,
        listPositions: async () => (placeOrder.mock.calls.length ? [{ ticket: 77, symbol: 'XAUUSD', side: 'BUY', volume: 0.1, openPrice: 101 }] : []),
        orderSend,
        closePosition: jest.fn(),
      } as never,
      {
        recordOpen: jest.fn(),
        recordClose: jest.fn(),
        sumClosedPoints: jest.fn().mockResolvedValue(0),
        sumClosedUsd: jest.fn().mockResolvedValue(0),
      } as never,
      { submit } as never,
      { findOne: () => ({ exec: async () => ({ _id: new Types.ObjectId() }) }) } as never,
      telegram as never,
      rangeTrading as never,
      zoneBasket as never,
      candlePattern as never,
      brokerSync as never,
      {
        countActiveStrategySlots: jest.fn().mockResolvedValue(0),
        assertCanEnableStrategy: jest.fn().mockResolvedValue(undefined),
      } as never,
      { evaluateForOwner: jest.fn().mockResolvedValue({ status: 'TRADING_ALLOWED' }) } as never,
      { notifyOwner: jest.fn() } as never,
    );

    await service.runSession(String(session._id));
    await service.runSession(String(session._id));
    clock.mockRestore();

    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder.mock.calls[0]).toMatchObject([String(ownerId), String(accountId), { symbol: 'XAUUSD', side: 'BUY', volume: 0.1 }]);
    const { stopLoss, takeProfit } = placeOrder.mock.calls[0][2] as { stopLoss: number; takeProfit: number };
    expect(stopLoss).toBeLessThan(101);
    expect(takeProfit).toBeGreaterThan(101);
    expect(submit).not.toHaveBeenCalled();
    expect(session.managedTickets).toEqual([77]);
  });
});

describe('Ichimoku settings on save', () => {
  /** The strategy parameters that a save would store. */
  const saved = async (previousStrategy: string, input: Record<string, unknown>) => {
    const ownerId = new Types.ObjectId();
    const accountId = new Types.ObjectId();
    let stored: Record<string, number> = {};
    const service = new AutoTradeService(
      {
        findOne: () => ({ exec: async () => ({
          enabled: true, strategyId: previousStrategy, strategyParams: { basePeriod: 30, tradeSide: 1, maxTradesPerDay: 2, stopLossPoints: 7 },
        }) }),
        findOneAndUpdate: (_filter: unknown, update: { $set: { strategyParams: Record<string, number> } }) => {
          stored = update.$set.strategyParams;
          throw new Error('saved');
        },
      } as never,
      { findOne: () => ({ exec: async () => ({ platform: 'MT5' }) }) } as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      { defaultChatId: () => '' } as never,
      {} as never, {} as never, {} as never, {} as never,
      { countActiveStrategySlots: async () => 0, assertCanEnableStrategy: async () => undefined } as never,
      {} as never, {} as never,
    );
    await expect(service.upsert(String(ownerId), {
      accountId: String(accountId), enabled: false, strategyId: 'ICHIMOKU_CLOUD', symbol: 'XAUUSD', volume: 0.03, timeframe: 15, ...input,
    } as never)).rejects.toThrow('saved');
    return stored;
  };

  it('keeps the settings when a quick stop or start sends none', async () => {
    expect(await saved('ICHIMOKU_CLOUD', {})).toMatchObject({ basePeriod: 30, spanBPeriod: 52, tradeSide: 1, maxTradesPerDay: 2 });
  });

  it('takes new settings, and the defaults after another strategy', async () => {
    expect(await saved('ICHIMOKU_CLOUD', { params: { tradeSide: 2 } })).toMatchObject({ basePeriod: 26, tradeSide: 2, maxTradesPerDay: 0 });
    expect(await saved('GOLD_SCALP', {})).toMatchObject({ basePeriod: 26, tradeSide: 0, maxTradesPerDay: 0 });
  });

  it('keeps the Gold Scalp maximum SL on a quick start, and does not take the one of another strategy', async () => {
    expect(await saved('GOLD_SCALP', { strategyId: 'GOLD_SCALP' })).toMatchObject({ stopLossPoints: 7 });
    expect(await saved('GOLD_SCALP', { strategyId: 'GOLD_SCALP', stopLossPoints: 5 })).toMatchObject({ stopLossPoints: 5, slBufferPoints: 1 });
    expect(await saved('RANGE_TRADING', { strategyId: 'GOLD_SCALP' })).toMatchObject({ stopLossPoints: 10 });
  });
});

describe('MRPC Scalp growth mode while MT5 still downloads D1', () => {
  it('asks for one-hour candles with the code of MT5; 60 is refused', async () => {
    const asked: number[] = [];
    const priceHistory = async (_p: string, _t: string, query: { timeframe: number }) => {
      asked.push(query.timeframe);
      if (query.timeframe === 60 || query.timeframe === 16408) throw new Error('History for XAUUSD is still downloading');
      return [];
    };
    const self = { connections: { priceHistory }, resolveXauusdScalpNewsStatus: async () => 'CLEAR' };
    const run = (AutoTradeService.prototype as unknown as { tryMrpcGrowthRobotEvaluation: Function }).tryMrpcGrowthRobotEvaluation;
    await expect(run.call(
      self, { symbol: 'XAUUSD', ownerId: 'o', strategyId: 'XAUUSD_MRPC_SCALP', strategyParams: {} }, { platform: 'MT5', terminalId: 't' }, { bid: 4000, ask: 4000.3 }, [],
    )).resolves.toBeNull();
    // The first six are the full set; then M5, M15 and H1.
    expect(asked.slice(6)).toEqual([5, 15, 16385]);
  });
});
