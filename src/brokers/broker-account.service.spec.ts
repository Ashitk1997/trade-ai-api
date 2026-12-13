import { ConflictException } from '@nestjs/common';
jest.mock('@nestjs/common', () => {
  class HttpException extends Error {}
  return {
    ...jest.requireActual('@nestjs/common'),
    Injectable: () => (target: Function) => target,
    Logger: class Logger { log() {} warn() {} },
    BadRequestException: class BadRequestException extends HttpException {},
    BadGatewayException: class BadGatewayException extends HttpException {},
    ConflictException: class ConflictException extends HttpException {},
    NotFoundException: class NotFoundException extends HttpException {},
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

import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { BrokerAccountService } from './broker-account.service';
import { CredentialEncryptionService } from './credential-encryption.service';
import { CreateBrokerAccountDto } from './dto/create-broker-account.dto';
import { MetaRpcUnknownOutcomeError } from './metarpc.types';

type StoredAccount = {
  _id: Types.ObjectId;
  id: string;
  ownerId: Types.ObjectId;
  platform: 'MT4' | 'MT5';
  brokerName: string;
  serverName: string;
  accountLogin: string;
  password: { ciphertext: string; iv: string; authTag: string };
  connectionMode: 'CLUSTER' | 'HOST';
  connectionStatus: string;
  enabled: boolean;
  tradingMode: 'PAPER_TRADING' | 'LIVE';
  liveTradingEnabled: boolean;
  tradingAllowed: boolean;
  balance?: number;
  equity?: number;
  margin?: number;
  freeMargin?: number;
  currency?: string;
  terminalId?: string;
  keepSession?: boolean;
  createdAt: Date;
  updatedAt: Date;
  get: (key: string) => unknown;
  save: () => Promise<StoredAccount>;
};

function memoryModel() {
  const docs: StoredAccount[] = [];
  return {
    docs,
    create: jest.fn(async (data: Omit<StoredAccount, 'id' | '_id' | 'get' | 'save' | 'createdAt' | 'updatedAt'>) => {
      const _id = new Types.ObjectId();
      const doc = {
        ...data,
        _id,
        id: String(_id),
        createdAt: new Date(),
        updatedAt: new Date(),
        get(key: string) {
          return (doc as Record<string, unknown>)[key];
        },
        async save() {
          doc.updatedAt = new Date();
          return doc;
        },
      } as StoredAccount;
      docs.push(doc);
      return doc;
    }),
    countDocuments(query?: { ownerId?: unknown }) {
      return {
        exec: async () => {
          if (!query?.ownerId) return docs.length;
          return docs.filter((doc) => String(doc.ownerId) === String(query.ownerId)).length;
        },
      };
    },
    findOne(query: { _id: unknown; ownerId: unknown }) {
      const chain = {
        select: () => chain,
        exec: async () => docs.find((doc) => (
          String(doc._id) === String(query._id) && String(doc.ownerId) === String(query.ownerId)
        )) ?? null,
      };
      return chain;
    },
  };
}

describe('BrokerAccountService account isolation', () => {
  const ownerId = new Types.ObjectId().toString();
  const encryption = new CredentialEncryptionService({
    get: (name: string) => (name === 'BROKER_CREDENTIAL_ENCRYPTION_KEY' ? 'ab'.repeat(32) : undefined),
  } as never);
  const connections = { disconnect: jest.fn() };
  const streams = { closeTerminal: jest.fn() };

  const autoTradeSessions = { find: jest.fn(), deleteMany: jest.fn() };
  const strategyAssignments = { find: jest.fn(), deleteMany: jest.fn() };
  const billing = {
    assertCanAddBrokerAccount: jest.fn().mockResolvedValue(undefined),
  };
  const newsRisk = {
    assertOrderAllowed: jest.fn().mockResolvedValue(undefined),
  };
  const tradeJournals = { find: jest.fn(), deleteMany: jest.fn() };

  function serviceWith(model: ReturnType<typeof memoryModel>) {
    return new BrokerAccountService(
      model as never,
      autoTradeSessions as never,
      strategyAssignments as never,
      tradeJournals as never,
      encryption,
      connections as never,
      streams as never,
      billing as never,
      newsRisk as never,
    );
  }

  function createInput(login: string, platform: 'MT4' | 'MT5'): CreateBrokerAccountDto {
    return {
      platform,
      displayName: `Account ${login}`,
      brokerName: 'Same Broker',
      serverName: platform === 'MT4' ? 'SameBroker-MT4' : 'SameBroker-MT5',
      accountLogin: login,
      password: `secret-${login}`,
      connectionMode: 'CLUSTER',
    };
  }

  it('refuses an order on a disabled symbol before anything is sent to MT5', async () => {
    const model = memoryModel();
    const orderSend = jest.fn();
    const symbolAccess = {
      assertTradeAllowed: jest.fn().mockRejectedValue(new ConflictException('XAGUSD is disabled by the platform owner. No order was sent.')),
    };
    const service = new BrokerAccountService(
      model as never,
      autoTradeSessions as never,
      strategyAssignments as never,
      tradeJournals as never,
      encryption,
      { ...connections, orderSend } as never,
      streams as never,
      billing as never,
      newsRisk as never,
      symbolAccess as never,
    );
    const account = await service.create(ownerId, createInput('2001', 'MT5'));
    const stored = model.docs[0]! as unknown as Record<string, unknown>;
    stored.connectionStatus = 'CONNECTED';
    stored.terminalId = 'terminal-1';

    await expect(
      service.placeOrder(ownerId, account.id, { symbol: 'XAGUSDm', side: 'BUY', volume: 0.01, stopLoss: 1 } as never),
    ).rejects.toThrow(/disabled by the platform owner/);
    expect(symbolAccess.assertTradeAllowed).toHaveBeenCalledWith(ownerId, 'XAGUSDm');
    expect(orderSend).not.toHaveBeenCalled();
  });

  it('keeps another account unchanged when one account is disabled', async () => {
    const model = memoryModel();
    const service = serviceWith(model);
    const first = await service.create(ownerId, createInput('1001', 'MT4'));
    const second = await service.create(ownerId, createInput('1002', 'MT5'));
    const other = model.docs[1]!;
    other.balance = 2500;
    other.equity = 2480;
    other.margin = 100;
    other.freeMargin = 2380;
    other.currency = 'USD';
    const before = {
      password: other.password.ciphertext,
      enabled: other.enabled,
      tradingMode: other.tradingMode,
      liveTradingEnabled: other.liveTradingEnabled,
      tradingAllowed: other.tradingAllowed,
      balance: other.balance,
      equity: other.equity,
      margin: other.margin,
      freeMargin: other.freeMargin,
      currency: other.currency,
      serverName: other.serverName,
      accountLogin: other.accountLogin,
    };

    const updated = await service.update(ownerId, first.id, { enabled: false });

    expect(updated.enabled).toBe(false);
    expect(updated.id).toBe(first.id);
    expect(updated.tradingMode).toBe('PAPER_TRADING');
    expect(updated.liveTradingEnabled).toBe(false);
    expect(JSON.stringify(updated)).not.toContain('secret-');
    expect(updated).not.toHaveProperty('password');
    expect({
      password: other.password.ciphertext,
      enabled: other.enabled,
      tradingMode: other.tradingMode,
      liveTradingEnabled: other.liveTradingEnabled,
      tradingAllowed: other.tradingAllowed,
      balance: other.balance,
      equity: other.equity,
      margin: other.margin,
      freeMargin: other.freeMargin,
      currency: other.currency,
      serverName: other.serverName,
      accountLogin: other.accountLogin,
    }).toEqual(before);
    expect(second.id).not.toBe(first.id);
    expect(connections.disconnect).not.toHaveBeenCalled();
  });

  it('does not mark a paper account live when trading is turned on', async () => {
    const model = memoryModel();
    const service = serviceWith(model);
    const account = await service.create(ownerId, createInput('1003', 'MT5'));

    await expect(service.update(ownerId, account.id, {
      enabled: true,
      tradingAllowed: true,
      liveTradingEnabled: true,
    })).rejects.toBeInstanceOf(BadRequestException);

    const stored = model.docs[0]!;
    expect(stored.tradingMode).toBe('PAPER_TRADING');
    expect(stored.liveTradingEnabled).toBe(false);
    expect(stored.tradingAllowed).toBe(false);
  });

  it('creates accounts in paper mode and omits stored credentials', async () => {
    const model = memoryModel();
    const service = serviceWith(model);
    const account = await service.create(ownerId, createInput('1004', 'MT5'));

    expect(account).toMatchObject({
      enabled: true,
      tradingMode: 'PAPER_TRADING',
      liveTradingEnabled: false,
      tradingAllowed: false,
      platform: 'MT5',
    });
    expect(account).not.toHaveProperty('password');
    expect(model.docs[0]?.password.ciphertext).not.toContain('secret-1004');
  });
});

describe('BrokerAccountService close after an unknown broker outcome', () => {
  const ownerId = new Types.ObjectId().toString();
  const encryption = new CredentialEncryptionService({
    get: (name: string) => (name === 'BROKER_CREDENTIAL_ENCRYPTION_KEY' ? 'ab'.repeat(32) : undefined),
  } as never);

  async function setup(openTicketsAfter: number[]) {
    const model = memoryModel();
    const connections = {
      disconnect: jest.fn(),
      orderClose: jest.fn().mockRejectedValue(new MetaRpcUnknownOutcomeError('/OrderClose')),
      listPositions: jest.fn().mockResolvedValue(openTicketsAfter.map((ticket) => ({ ticket, volume: 0.1 }))),
      invalidateTerminalReads: jest.fn(),
    };
    const service = new BrokerAccountService(
      model as never,
      { find: jest.fn(), deleteMany: jest.fn() } as never,
      { find: jest.fn(), deleteMany: jest.fn() } as never,
      { find: jest.fn(), deleteMany: jest.fn() } as never,
      encryption,
      connections as never,
      { closeTerminal: jest.fn() } as never,
      { assertCanAddBrokerAccount: jest.fn().mockResolvedValue(undefined) } as never,
      { assertOrderAllowed: jest.fn().mockResolvedValue(undefined) } as never,
    );
    service.closeRecoveryDelayMs = 0;
    const account = await service.create(ownerId, {
      platform: 'MT5',
      displayName: 'Close test',
      brokerName: 'Broker',
      serverName: 'Broker-MT5',
      accountLogin: '2001',
      password: 'secret-2001',
      connectionMode: 'CLUSTER',
    });
    model.docs[0]!.connectionStatus = 'CONNECTED';
    model.docs[0]!.terminalId = 'term-1';
    return { service, connections, accountId: account.id };
  }

  it('reports the close as done when a fresh lookup shows the ticket gone, without resending', async () => {
    const { service, connections, accountId } = await setup([999]);
    const result = await service.closePosition(ownerId, accountId, { ticket: 555 });
    expect(result.execution.returnedStringCode).toBe('CONFIRMED_BY_POSITION_LOOKUP');
    expect(connections.orderClose).toHaveBeenCalledTimes(1);
    expect(connections.invalidateTerminalReads).toHaveBeenCalled();
  });

  it('surfaces the unknown outcome when the ticket is still open, without resending', async () => {
    const { service, connections, accountId } = await setup([555]);
    await expect(service.closePosition(ownerId, accountId, { ticket: 555 })).rejects.toBeInstanceOf(MetaRpcUnknownOutcomeError);
    expect(connections.orderClose).toHaveBeenCalledTimes(1);
  });

  it('surfaces the unknown outcome when the lookup itself fails', async () => {
    const { service, connections, accountId } = await setup([]);
    connections.listPositions.mockRejectedValue(new Error('timeout'));
    await expect(service.closePosition(ownerId, accountId, { ticket: 555 })).rejects.toBeInstanceOf(MetaRpcUnknownOutcomeError);
    expect(connections.orderClose).toHaveBeenCalledTimes(1);
  });
});
