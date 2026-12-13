jest.mock('@nestjs/common', () => {
  class HttpException extends Error {}
  return {
    Injectable: () => (target: Function) => target,
    Logger: class Logger { log() {} warn() {} },
    NotFoundException: class NotFoundException extends HttpException {},
    ConflictException: class ConflictException extends HttpException {},
    BadRequestException: class BadRequestException extends HttpException {},
  };
});
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ExecutionService } from './execution.service';

type Stored = Record<string, any> & { id: string; _id: Types.ObjectId; save: () => Promise<Stored> };

function valueMatches(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === 'object' && '$in' in expected) {
    return (expected as { $in: unknown[] }).$in.some((item) => String(actual) === String(item));
  }
  return String(actual) === String(expected);
}

function matches(doc: Stored, query: Record<string, unknown>): boolean {
  const or = query.$or as Record<string, unknown>[] | undefined;
  const rest = Object.entries(query).filter(([key]) => key !== '$or');
  const restOk = rest.every(([key, value]) => valueMatches(doc[key], value));
  if (!restOk) return false;
  if (!or) return true;
  return or.some((part) => Object.entries(part).every(([key, value]) => valueMatches(doc[key], value)));
}

function memoryJobs() {
  const docs: Stored[] = [];
  return {
    docs,
    async create(data: Record<string, unknown>) {
      const duplicate = docs.some((doc) => doc.executionId === data.executionId
        || (String(doc.accountId) === String(data.accountId) && doc.signalId === data.signalId));
      if (duplicate) {
        const error = new Error('duplicate') as Error & { code: number };
        error.code = 11000;
        throw error;
      }
      const _id = new Types.ObjectId();
      const doc = {
        ...data,
        riskValidation: { ...(data.riskValidation as object) },
        _id,
        id: String(_id),
        createdAt: new Date(),
        get(key: string) { return (doc as Record<string, unknown>)[key]; },
        async save() { return doc; },
      } as Stored;
      docs.push(doc);
      return doc;
    },
    find(query: Record<string, unknown>) {
      const chain = {
        sort: () => chain,
        limit: () => chain,
        exec: async () => docs.filter((doc) => matches(doc, query)),
      };
      return chain;
    },
    findOne(query: Record<string, unknown>) {
      return { exec: async () => docs.find((doc) => matches(doc, query)) ?? null };
    },
  };
}

describe('paper execution jobs', () => {
  const ownerId = new Types.ObjectId().toString();
  const accountId = new Types.ObjectId().toString();
  const assignmentId = new Types.ObjectId().toString();

  function preparation() {
    return {
      decision: {
        approved: true,
        mode: 'PAPER_TRADING' as const,
        orderSent: false as const,
        volume: 0.1,
        riskAmount: 100,
        reasons: [],
      },
      limits: {
        enabled: true,
        tradingAllowed: true,
        tradingMode: 'PAPER_TRADING' as const,
        liveTradingEnabled: false,
        riskPercent: 1,
        maxOpenPositions: 1,
        maxDailyTrades: 10,
        maxDailyLoss: 100,
        maxSymbolExposureLots: 1,
        maxSpreadPoints: 30,
        requireStopLoss: true,
        requireTakeProfit: true,
        symbols: ['XAUUSD'],
        timeframes: [5],
      },
      book: {
        equity: 10_000,
        accountCurrency: 'USD',
        openPositions: 0,
        tradesToday: 0,
        dailyLoss: 0,
        symbolExposureLots: 0,
      },
      spec: {
        symbol: 'XAUUSD',
        point: 0.01,
        tickSize: 0.01,
        tickValue: 1,
        contractSize: 100,
        volumeMin: 0.01,
        volumeMax: 50,
        volumeStep: 0.01,
        bid: 2649.8,
        ask: 2650,
      },
      intent: {
        symbol: 'XAUUSD',
        direction: 'BUY' as const,
        entryPrice: 2650,
        stopLoss: 2640,
        takeProfit: 2660,
        timeframe: 5,
      },
      accountId,
      strategyId: 'EMA_CROSS',
      strategyVersion: 1,
      magicNumber: 222000111,
    };
  }

  function serviceWith() {
    const jobs = memoryJobs();
    const risk = { preparePaperCheck: jest.fn(async () => preparation()) };
    const connections = {
      listPositions: jest.fn(async (): Promise<Array<Record<string, unknown>>> => []),
      tradeHistory: jest.fn(async (): Promise<Array<Record<string, unknown>>> => []),
      orderSend: jest.fn(),
    };
    const accounts = {
      findOne: () => ({
        exec: async () => ({
          _id: new Types.ObjectId(accountId),
          platform: 'MT5',
          connectionStatus: 'CONNECTED',
          terminalId: 'terminal-1',
        }),
      }),
    };
    const service = new ExecutionService(jobs as never, risk as never, accounts as never, connections as never);
    return { service, jobs, risk, orderSend: connections.orderSend, connections, accounts };
  }

  const order = {
    symbol: 'XAUUSD',
    direction: 'BUY' as const,
    stopLoss: 2640,
    takeProfit: 2660,
    timeframe: 5,
  };

  it('fills one paper job per account queue and rejects a duplicate execution id', async () => {
    const { service, jobs, orderSend } = serviceWith();
    const filled = await service.submit(ownerId, assignmentId, {
      ...order,
      executionId: 'exec-paper-001',
      signalId: 'signal-paper-001',
    });
    const duplicate = await service.submit(ownerId, assignmentId, {
      ...order,
      executionId: 'exec-paper-001',
      signalId: 'signal-paper-001',
    });
    const second = await service.submit(ownerId, assignmentId, {
      ...order,
      executionId: 'exec-paper-002',
      signalId: 'signal-paper-002',
    });

    expect(filled).toMatchObject({
      accountId,
      strategyId: 'EMA_CROSS',
      strategyVersion: 1,
      signalId: 'signal-paper-001',
      executionId: 'exec-paper-001',
      symbol: 'XAUUSD',
      direction: 'BUY',
      state: 'filled',
      brokerOrderStatus: 'NOT_SENT',
      reconciliationStatus: 'NOT_REQUIRED',
      volume: 0.1,
      fillPrice: 2650,
      orderSent: false,
      riskValidation: { approved: true, orderSent: false, volume: 0.1 },
    });
    expect(duplicate.id).toBe(filled.id);
    expect(duplicate.state).toBe('filled');
    expect(second.state).toBe('rejected');
    expect(second.orderSent).toBe(false);
    expect(second.volume).toBeUndefined();
    expect(jobs.docs.filter((doc) => doc.state === 'filled')).toHaveLength(1);
    expect(jobs.docs).toHaveLength(2);
    expect(orderSend).not.toHaveBeenCalled();
  });

  it('does not retry a timed-out attempt until broker history confirms it', async () => {
    const { service, jobs, connections, orderSend } = serviceWith();
    const jobId = new Types.ObjectId();
    jobs.docs.push({
      _id: jobId,
      id: String(jobId),
      ownerId: new Types.ObjectId(ownerId),
      accountId: new Types.ObjectId(accountId),
      assignmentId: new Types.ObjectId(assignmentId),
      strategyId: 'EMA_CROSS',
      strategyVersion: 1,
      signalId: 'signal-timeout-001',
      executionId: 'exec-timeout-001',
      magicNumber: 222000111,
      symbol: 'XAUUSD',
      direction: 'BUY',
      state: 'sent',
      brokerOrderStatus: 'SENT',
      reconciliationStatus: 'PENDING',
      riskValidation: { approved: true, reasons: [], orderSent: false },
      createdAt: new Date(),
      get(key: string) { return (this as Record<string, unknown>)[key]; },
      async save() { return this; },
    } as Stored);

    const timedOut = await service.noteBrokerTimeout(ownerId, String(jobId));
    expect(timedOut).toMatchObject({ state: 'unknown', brokerOrderStatus: 'UNKNOWN', reconciliationStatus: 'PENDING', orderSent: false });
    await expect(service.submit(ownerId, assignmentId, {
      ...order,
      executionId: 'exec-paper-003',
      signalId: 'signal-paper-003',
    })).rejects.toBeInstanceOf(ConflictException);
    expect(orderSend).not.toHaveBeenCalled();

    connections.listPositions.mockResolvedValue([]);
    connections.tradeHistory.mockResolvedValue([{
      ticket: 44,
      symbol: 'XAUUSD',
      side: 'BUY',
      volume: 0.1,
      priceOpen: 2650,
      magicNumber: 222000111,
    }]);
    const reconciled = await service.reconcile(ownerId, String(jobId));
    expect(reconciled).toMatchObject({
      state: 'reconciled',
      brokerOrderStatus: 'FILLED',
      reconciliationStatus: 'RECONCILED',
      brokerTicket: 44,
      orderSent: false,
    });
    expect(orderSend).not.toHaveBeenCalled();

    connections.tradeHistory.mockRejectedValue(new Error('timeout'));
    jobs.docs[0]!.state = 'unknown';
    const stillUnknown = await service.reconcile(ownerId, String(jobId));
    expect(stillUnknown.state).toBe('unknown');
    expect(orderSend).not.toHaveBeenCalled();
  });
});
