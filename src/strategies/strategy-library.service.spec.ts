jest.mock('@nestjs/common', () => {
  class HttpException extends Error {}
  return {
    Injectable: () => (target: Function) => target,
    Logger: class Logger { log() {} warn() {} },
    BadRequestException: class BadRequestException extends HttpException {},
    ConflictException: class ConflictException extends HttpException {},
    NotFoundException: class NotFoundException extends HttpException {},
  };
});
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { defaultMagicNumber } from './strategy-assignment.defaults';
import { StrategyLibraryService } from './strategy-library.service';

type Stored = Record<string, any> & { id: string; _id: Types.ObjectId };

function matches(doc: Stored, query?: Record<string, unknown>) {
  if (!query) return true;
  return Object.entries(query).every(([key, value]) => String(doc[key]) === String(value));
}

function memoryCollection() {
  const docs: Stored[] = [];
  return {
    docs,
    async create(data: Record<string, unknown>) {
      const _id = new Types.ObjectId();
      const doc = {
        ...data,
        parameterDefaults: data.parameterDefaults ? { ...(data.parameterDefaults as object) } : undefined,
        risk: data.risk ? { ...(data.risk as object) } : undefined,
        execution: data.execution ? { ...(data.execution as object) } : undefined,
        symbols: Array.isArray(data.symbols) ? [...data.symbols] : data.symbols,
        timeframes: Array.isArray(data.timeframes) ? [...data.timeframes] : data.timeframes,
        _id,
        id: String(_id),
        createdAt: new Date(),
        async save(this: Stored) {
          return this;
        },
      } as Stored;
      docs.push(doc);
      return doc;
    },
    find(query?: Record<string, unknown>) {
      const chain = {
        sort: () => chain,
        exec: async () => docs.filter((doc) => matches(doc, query)),
      };
      return chain;
    },
    findOne(query: Record<string, unknown>) {
      return { exec: async () => docs.find((doc) => matches(doc, query)) ?? null };
    },
    async updateOne(
      filter: Record<string, unknown>,
      update: { $setOnInsert?: Record<string, unknown> },
      options?: { upsert?: boolean },
    ) {
      if (docs.some((doc) => matches(doc, filter))) return { matchedCount: 1 };
      if (!options?.upsert || !update.$setOnInsert) return { matchedCount: 0 };
      const _id = new Types.ObjectId();
      docs.push({
        ...update.$setOnInsert,
        parameterDefaults: { ...(update.$setOnInsert.parameterDefaults as object) },
        _id,
        id: String(_id),
      });
      return { upsertedCount: 1 };
    },
  };
}

describe('strategy assignment isolation', () => {
  const ownerId = new Types.ObjectId().toString();

  function harness() {
    const definitions = memoryCollection();
    const assignments = memoryCollection();
    const accounts = memoryCollection();
    const service = new StrategyLibraryService(
      definitions as never,
      assignments as never,
      accounts as never,
      {
        countActiveStrategySlots: jest.fn().mockResolvedValue(0),
        assertCanEnableStrategy: jest.fn().mockResolvedValue(undefined),
      } as never,
    );
    const account = (login: string) => {
      const _id = new Types.ObjectId();
      const doc = { _id, id: String(_id), ownerId: new Types.ObjectId(ownerId), accountLogin: login };
      accounts.docs.push(doc as Stored);
      return doc;
    };
    return { service, definitions, assignments, account };
  }

  it('gives each account its own magic number for the same strategy', () => {
    const first = new Types.ObjectId().toString();
    const second = new Types.ObjectId().toString();
    expect(defaultMagicNumber(first, 'EMA_CROSS')).not.toBe(defaultMagicNumber(second, 'EMA_CROSS'));
  });

  it('keeps version 1 unchanged when the catalog seed runs again', async () => {
    const { service, definitions } = harness();
    const entry = {
      id: 'AI_MOMENTUM' as const,
      name: 'AI Momentum',
      description: 'Band break.',
      defaults: { movePercent: 0.05 },
    };
    await service.seedVersions([entry]);
    entry.defaults.movePercent = 9;
    entry.name = 'Changed';
    await service.seedVersions([entry]);

    expect(definitions.docs).toHaveLength(1);
    expect(definitions.docs[0]?.name).toBe('AI Momentum');
    expect(definitions.docs[0]?.parameterDefaults.movePercent).toBe(0.05);
  });

  it('does not change another account assignment when one assignment is edited', async () => {
    const { service, definitions, assignments, account } = harness();
    await service.seedVersions([{
      id: 'EMA_CROSS',
      name: 'EMA Cross',
      description: 'Cross.',
      defaults: { fastPeriod: 9, slowPeriod: 21 },
    }]);
    const first = account('1001');
    const second = account('1002');
    const left = await service.createAssignment(ownerId, {
      accountId: first.id,
      strategyKey: 'EMA_CROSS',
      strategyVersion: 1,
      symbols: ['XAUUSD'],
      timeframes: [5],
      risk: { riskPercent: 1 },
    });
    const right = await service.createAssignment(ownerId, {
      accountId: second.id,
      strategyKey: 'EMA_CROSS',
      strategyVersion: 1,
      symbols: ['EURUSD'],
      timeframes: [15],
      risk: { riskPercent: 2, maxDailyLoss: 50 },
    });
    const before = JSON.parse(JSON.stringify(assignments.docs[1]));

    const published = await service.publishVersion({
      strategyKey: 'EMA_CROSS',
      parameterDefaults: { fastPeriod: 12 },
    });
    const updated = await service.updateAssignment(ownerId, left.id, {
      strategyVersion: published.version,
      enabled: true,
      symbols: ['GBPUSD'],
      timeframes: [30],
      risk: { riskPercent: 0.5, maxOpenPositions: 2 },
    });

    const storedRight = assignments.docs[1]!;
    expect(updated.strategyVersion).toBe(2);
    expect(updated.symbols).toEqual(['GBPUSD']);
    expect(updated.risk.riskPercent).toBe(0.5);
    expect(updated.execution.magicNumber).not.toBe(right.execution.magicNumber);
    expect(storedRight.strategyVersion).toBe(1);
    expect(storedRight.symbols).toEqual(before.symbols);
    expect(storedRight.timeframes).toEqual(before.timeframes);
    expect(storedRight.enabled).toBe(before.enabled);
    expect(storedRight.risk).toEqual(before.risk);
    expect(storedRight.execution).toEqual(before.execution);
    expect(String(storedRight.accountId)).toBe(String(before.accountId));
    expect(definitions.docs[0]?.parameterDefaults.fastPeriod).toBe(9);
    expect(definitions.docs[1]?.parameterDefaults.fastPeriod).toBe(12);
  });

  it('allows several strategies on one account', async () => {
    const { service, assignments, account } = harness();
    await service.seedVersions([
      { id: 'AI_MOMENTUM', name: 'AI Momentum', description: 'Band.', defaults: { movePercent: 0.05 } },
      { id: 'EMA_CROSS', name: 'EMA Cross', description: 'Cross.', defaults: { fastPeriod: 9, slowPeriod: 21 } },
    ]);
    const broker = account('1005');
    await service.createAssignment(ownerId, {
      accountId: broker.id,
      strategyKey: 'AI_MOMENTUM',
      strategyVersion: 1,
      symbols: ['XAUUSD'],
      timeframes: [5],
    });
    await service.createAssignment(ownerId, {
      accountId: broker.id,
      strategyKey: 'EMA_CROSS',
      strategyVersion: 1,
      symbols: ['EURUSD'],
      timeframes: [15],
    });

    expect(assignments.docs).toHaveLength(2);
    expect(assignments.docs.map((doc) => doc.strategyKey).sort()).toEqual(['AI_MOMENTUM', 'EMA_CROSS']);
  });

  it('rejects a second assignment of the same strategy on one account', async () => {
    const { service, account } = harness();
    await service.seedVersions([{
      id: 'RSI_REVERSION',
      name: 'RSI Reversion',
      description: 'RSI.',
      defaults: { rsiPeriod: 14 },
    }]);
    const broker = account('1003');
    await service.createAssignment(ownerId, {
      accountId: broker.id,
      strategyKey: 'RSI_REVERSION',
      strategyVersion: 1,
      symbols: ['USDJPY'],
      timeframes: [5],
    });
    await expect(service.createAssignment(ownerId, {
      accountId: broker.id,
      strategyKey: 'RSI_REVERSION',
      strategyVersion: 1,
      symbols: ['USDJPY'],
      timeframes: [15],
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects live trading on a paper assignment without an explicit live mode', async () => {
    const { service, assignments, account } = harness();
    await service.seedVersions([{
      id: 'AI_MOMENTUM',
      name: 'AI Momentum',
      description: 'Band.',
      defaults: { movePercent: 0.05 },
    }]);
    const broker = account('1004');
    const created = await service.createAssignment(ownerId, {
      accountId: broker.id,
      strategyKey: 'AI_MOMENTUM',
      strategyVersion: 1,
      symbols: ['XAUUSD'],
      timeframes: [5],
    });

    await expect(service.updateAssignment(ownerId, created.id, {
      enabled: true,
      liveTradingEnabled: true,
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(assignments.docs[0]?.tradingMode).toBe('PAPER_TRADING');
    expect(assignments.docs[0]?.liveTradingEnabled).toBe(false);
    expect(assignments.docs[0]?.enabled).toBe(false);
  });
});
