jest.mock('@nestjs/common', () => {
  class HttpException extends Error {}
  return {
    Injectable: () => (target: Function) => target,
    Logger: class Logger { log() {} warn() {} },
    NotFoundException: class NotFoundException extends HttpException {},
    BadRequestException: class BadRequestException extends HttpException {},
  };
});
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

import { Types } from 'mongoose';
import { RiskValidationService } from './risk-validation.service';

describe('RiskValidationService', () => {
  const ownerId = new Types.ObjectId().toString();
  const accountId = new Types.ObjectId();
  const assignmentId = new Types.ObjectId();

  function serviceWith(connections: {
    symbolSpecification: jest.Mock;
    accountSummary: jest.Mock;
    listPositions: jest.Mock;
    orderSend: jest.Mock;
  }) {
    const assignment = {
      id: String(assignmentId),
      _id: assignmentId,
      ownerId: new Types.ObjectId(ownerId),
      accountId,
      enabled: true,
      tradingMode: 'PAPER_TRADING',
      liveTradingEnabled: false,
      symbols: ['XAUUSD'],
      timeframes: [5],
      risk: {
        riskPercent: 1,
        maxOpenPositions: 3,
        maxDailyTrades: 10,
        maxDailyLoss: 100,
        maxSymbolExposureLots: 1,
        maxSpreadPoints: 30,
        requireStopLoss: true,
        requireTakeProfit: true,
      },
    };
    const account = {
      id: String(accountId),
      _id: accountId,
      ownerId: new Types.ObjectId(ownerId),
      platform: 'MT5',
      connectionStatus: 'CONNECTED',
      terminalId: 'terminal-1',
      enabled: true,
      tradingAllowed: true,
      tradingMode: 'PAPER_TRADING',
      liveTradingEnabled: false,
      equity: 10_000,
      currency: 'USD',
    };
    const assignments = {
      findOne: () => ({ exec: async () => assignment }),
    };
    const accounts = {
      findOne: () => ({ exec: async () => account }),
    };
    const journals = {
      find: () => ({ exec: async () => [] }),
    };
    return new RiskValidationService(assignments as never, accounts as never, journals as never, connections as never);
  }

  const intent = {
    symbol: 'XAUUSD',
    direction: 'BUY' as const,
    stopLoss: 2640,
    takeProfit: 2660,
    timeframe: 5,
  };

  it('approves a paper size from broker specs and does not send an order', async () => {
    const connections = {
      symbolSpecification: jest.fn(async () => ({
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
      })),
      accountSummary: jest.fn(async () => ({ equity: 10_000, currency: 'USD', profit: 0 })),
      listPositions: jest.fn(async () => []),
      orderSend: jest.fn(),
    };
    const decision = await serviceWith(connections).checkAssignment(ownerId, String(assignmentId), intent);

    expect(decision).toMatchObject({ approved: true, mode: 'PAPER_TRADING', orderSent: false, volume: 0.1 });
    expect(connections.orderSend).not.toHaveBeenCalled();
  });

  it('refuses the paper check when the broker specification cannot be read', async () => {
    const connections = {
      symbolSpecification: jest.fn(async () => { throw new Error('terminal offline'); }),
      accountSummary: jest.fn(),
      listPositions: jest.fn(),
      orderSend: jest.fn(),
    };
    const decision = await serviceWith(connections).checkAssignment(ownerId, String(assignmentId), intent);

    expect(decision.approved).toBe(false);
    expect(decision.orderSent).toBe(false);
    expect(decision.volume).toBeUndefined();
    expect(decision.reasons[0]).toBe('Broker symbol specification is unavailable.');
    expect(connections.orderSend).not.toHaveBeenCalled();
  });
});
