jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: object) => target,
  NotFoundException: class extends Error {},
}));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));
jest.mock('../brokers/broker-account.schema', () => ({ BrokerAccount: class {} }));
jest.mock('./position.repository', () => ({ PositionRepository: class {} }));
import { PositionOwnerSnapshotService } from './position-owner-snapshot.service';

describe('PositionOwnerSnapshotService', () => {
  const ownerId = '64b000000000000000000001';
  const live = '64b0000000000000000000a1';
  const down = '64b0000000000000000000a2';
  const removed = '64b0000000000000000000a3';
  const accounts = {
    find: () => ({
      select: () => ({
        exec: async () => [
          { id: live, connectionStatus: 'CONNECTED', accountLogin: '1' },
          { id: down, connectionStatus: 'DISCONNECTED', accountLogin: '2' },
        ],
      }),
    }),
  };
  const row = (accountId: string, ticket: number) => ({ accountId, ticket, symbol: 'XAUUSD', side: 'BUY', volume: 0.1, priceOpen: 2400, profit: 1 });
  const repository = {
    listOpenPositions: async () => [row(live, 1), row(down, 2), row(removed, 3)],
    listPendingOrders: async () => [row(live, 11), row(down, 12), row(removed, 13)],
  };

  it('shows positions and pending orders of connected accounts only', async () => {
    const service = new PositionOwnerSnapshotService(accounts as never, repository as never);
    const snap = await service.getOwnerSnapshot(ownerId);
    expect(snap.positions.map((p) => p.ticket)).toEqual([1]);
    expect(snap.pendingOrders.map((p) => p.ticket)).toEqual([11]);
    expect(snap.summary.totalPositions).toBe(1);
  });
});
