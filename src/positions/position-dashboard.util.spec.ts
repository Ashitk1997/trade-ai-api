import { buildPositionDashboard } from './position-dashboard.util';

describe('buildPositionDashboard', () => {
  it('aggregates floating pnl and pending orders', () => {
    const summary = buildPositionDashboard(
      [
        { accountId: 'a1', side: 'BUY', profit: 10 },
        { accountId: 'a1', side: 'SELL', profit: -4 },
        { accountId: 'a2', side: 'BUY', profit: 2 },
      ],
      [{ accountId: 'a1' }],
      new Map([['a1', { displayName: 'Main' }]]),
    );
    expect(summary.totalOpenPositions).toBe(3);
    expect(summary.totalBuyPositions).toBe(2);
    expect(summary.totalSellPositions).toBe(1);
    expect(summary.netFloatingPnl).toBe(8);
    expect(summary.totalPendingOrders).toBe(1);
    expect(summary.accounts.find((row) => row.accountId === 'a1')?.displayName).toBe('Main');
  });
});