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

describe('auto-trade paper bridge', () => {
  it('queues one paper job for a new signal and does not send a broker order', async () => {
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
      lastPaperExecutionId: undefined as string | undefined,
      activityLog: [] as Array<{ kind: string; message: string }>,
      async save() { return this; },
    };
    let recorded: { symbol: string; direction: string; timeframe: number } | undefined;
    const placeOrder = jest.fn();
    const orderSend = jest.fn();
    const submit = jest.fn(async (_ownerId: string, _assignmentId: string, input: { symbol: string; direction: string; timeframe: number }) => {
      recorded = input;
      return {
        state: 'filled',
        executionId: 'exec-auto-paper',
        volume: 0.1,
        fillPrice: 101,
        orderSent: false,
        riskValidation: { reasons: [], orderSent: false },
      };
    });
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
      { findOwnedAccount: async () => ({ platform: 'MT5', connectionStatus: 'CONNECTED', terminalId: 'terminal-1' }) } as never,
      {
        symbolInfoTick: async () => ({ bid: 100.5, ask: 101 }),
        priceHistory: async () => [
          { time: 1_700_000_000, open: 100, high: 101.2, low: 99.8, close: 101 },
          { time: 1_700_000_300, open: 101, high: 101.5, low: 100.9, close: 101.2 },
        ],
        listPositions: async () => [],
        orderSend,
        placeOrder,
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

    expect(submit).toHaveBeenCalledTimes(1);
    expect(recorded).toMatchObject({
      symbol: 'XAUUSD',
      direction: 'BUY',
      timeframe: 5,
    });
    expect(placeOrder).not.toHaveBeenCalled();
    expect(orderSend).not.toHaveBeenCalled();
    expect(session.lastPaperSignal).toBe('BUY');
    expect(session.lastPaperExecutionId).toBe('exec-auto-paper');
    expect(session.activityLog.some((entry) => entry.message.includes('No broker order was sent.'))).toBe(true);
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
          enabled: true, strategyId: previousStrategy, strategyParams: { rangeFilter: 0, tradeSide: 1, maxTradesPerDay: 2 },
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
    expect(await saved('ICHIMOKU_CLOUD', {})).toMatchObject({ rangeFilter: 0, strictLagging: 1, tradeSide: 1, maxTradesPerDay: 2 });
  });

  it('takes new settings, and the defaults after another strategy', async () => {
    expect(await saved('ICHIMOKU_CLOUD', { params: { tradeSide: 2 } })).toMatchObject({ rangeFilter: 1, tradeSide: 2, maxTradesPerDay: 0 });
    expect(await saved('GOLD_SCALP', {})).toMatchObject({ rangeFilter: 1, tradeSide: 0, maxTradesPerDay: 0 });
  });
});
