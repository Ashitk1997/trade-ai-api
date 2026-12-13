jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: object) => target,
  Inject: () => () => undefined,
  forwardRef: (fn: () => unknown) => fn,
  Logger: class { warn() {} debug() {} },
}));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));
jest.mock('./position.repository', () => ({ PositionRepository: class {} }));
jest.mock('./position.gateway', () => ({ PositionGateway: class {} }));
jest.mock('../brokers/metarpc-live-ticks.service', () => ({ MetaRpcLiveTicksService: class {} }));
jest.mock('../brokers/metarpc-connection.service', () => ({ MetaRpcConnectionService: class {} }));
import { PositionEventProcessor } from './position-event.processor';

describe('PositionEventProcessor', () => {
  const repository = {
    upsertOpenPosition: jest.fn(async () => ({
      ticket: 11,
      symbol: 'XAUUSD',
      side: 'BUY',
      volume: 0.1,
      priceOpen: 2400,
      lastUpdatedAt: 1,
      status: 'OPEN',
    })),
    markPositionClosed: jest.fn(async () => ({ profit: -1 })),
    updateProfitOnly: jest.fn(async () => ({ ticket: 11 })),
    findOpenPosition: jest.fn(async () => ({
      symbol: 'XAUUSD',
      side: 'BUY' as const,
      priceCurrent: 2400,
    })),
    recordEvent: jest.fn(async () => true),
    upsertPendingOrder: jest.fn(async () => undefined),
    removePendingOrder: jest.fn(async () => undefined),
    listPendingOrders: jest.fn(async () => []),
    reconcilePendingFromRest: jest.fn(async () => ({ pendingCount: 1 })),
    toSnapshotRow: jest.fn(() => ({
      accountId: 'acc',
      ticket: 11,
      symbol: 'XAUUSD',
      side: 'BUY' as const,
      volume: 0.1,
      priceOpen: 2400,
      lastUpdatedAt: 1,
      status: 'OPEN' as const,
    })),
  };
  const gateway = { emitToOwner: jest.fn() };
  const liveTicks = {
    warmTickStream: jest.fn(),
    latest: jest.fn(() => undefined),
  };
  const connections = {
    symbolInfoTick: jest.fn(async () => ({ bid: 0, ask: 0 })),
    listPositions: jest.fn(async () => []),
    invalidateTerminalReads: jest.fn(),
  };
  const context = {
    ownerId: 'owner',
    accountId: 'acc',
    terminalId: 'term',
    accountLogin: '50123456',
    brokerName: 'Demo',
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('handles position opened from OnTrade frames', async () => {
    const processor = new PositionEventProcessor(
      repository as never,
      gateway as never,
      liveTicks as never,
      connections as never,
    );
    await processor.handleStream('OnTrade', {
      eventData: {
        newPositions: [{
          ticket: 11,
          symbol: 'XAUUSD',
          type: 0,
          volume: 0.1,
          priceOpen: 2400,
          profit: 1,
        }],
      },
    }, context);

    expect(repository.upsertOpenPosition).toHaveBeenCalled();
    expect(gateway.emitToOwner).toHaveBeenCalledWith('owner', 'positions:opened', expect.any(Object));
  });

  it('handles position closed from OnTrade frames', async () => {
    const processor = new PositionEventProcessor(
      repository as never,
      gateway as never,
      liveTicks as never,
      connections as never,
    );
    await processor.handleStream('OnTrade', {
      eventData: { disappearedPositions: [{ ticket: 11, profit: -2 }] },
    }, context);
    expect(repository.markPositionClosed).toHaveBeenCalledWith('owner', 'acc', 11, expect.any(Object));
    expect(gateway.emitToOwner).toHaveBeenCalledWith('owner', 'positions:closed', expect.any(Object));
  });

  it('throttles profit updates', async () => {
    jest.useFakeTimers();
    const processor = new PositionEventProcessor(
      repository as never,
      gateway as never,
      liveTicks as never,
      connections as never,
    );
    await processor.handleStream('OnPositionProfit', {
      updatedPositions: [{ ticket: 11, profit: 4.5 }],
    }, context);
    expect(gateway.emitToOwner).toHaveBeenCalledWith('owner', 'positions:profit', expect.any(Object));
    jest.advanceTimersByTime(600);
    await Promise.resolve();
    expect(repository.updateProfitOnly).toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('reconciles when MRPC ticket snapshot changes', async () => {
    const reconcile = jest.fn(async () => undefined);
    const processor = new PositionEventProcessor(
      repository as never,
      gateway as never,
      liveTicks as never,
      connections as never,
    );
    processor.bindReconcile(reconcile);
    await processor.handleStream(
      'OnPositionsAndPendingOrdersTickets',
      { positionTickets: [1], pendingOrderTickets: [2] },
      context,
    );
    await processor.handleStream(
      'OnPositionsAndPendingOrdersTickets',
      { positionTickets: [1, 3], pendingOrderTickets: [2] },
      context,
    );
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledWith(context, 'OnPositionsAndPendingOrdersTickets');
  });
});