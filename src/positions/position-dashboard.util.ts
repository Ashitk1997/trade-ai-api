import { PositionDashboardSummary } from './position.types';

type PositionLike = {
  accountId: string;
  side: 'BUY' | 'SELL';
  profit?: number;
};

type PendingLike = { accountId: string };

export function buildPositionDashboard(
  positions: PositionLike[],
  pendingOrders: PendingLike[],
  accountMeta: Map<string, { displayName?: string }>,
): PositionDashboardSummary {
  let totalFloatingProfit = 0;
  let totalFloatingLoss = 0;
  let totalBuy = 0;
  let totalSell = 0;
  const byAccount = new Map<string, {
    displayName?: string;
    openPositions: number;
    buyPositions: number;
    sellPositions: number;
    netFloatingPnl: number;
    pendingOrders: number;
  }>();

  const ensure = (accountId: string) => {
    const existing = byAccount.get(accountId);
    if (existing) return existing;
    const created = {
      displayName: accountMeta.get(accountId)?.displayName,
      openPositions: 0,
      buyPositions: 0,
      sellPositions: 0,
      netFloatingPnl: 0,
      pendingOrders: 0,
    };
    byAccount.set(accountId, created);
    return created;
  };

  for (const row of positions) {
    const profit = row.profit ?? 0;
    if (profit >= 0) totalFloatingProfit += profit;
    else totalFloatingLoss += profit;
    if (row.side === 'BUY') totalBuy += 1;
    else totalSell += 1;
    const bucket = ensure(String(row.accountId));
    bucket.openPositions += 1;
    bucket.netFloatingPnl += profit;
    if (row.side === 'BUY') bucket.buyPositions += 1;
    else bucket.sellPositions += 1;
  }

  for (const row of pendingOrders) {
    ensure(String(row.accountId)).pendingOrders += 1;
  }

  const netFloatingPnl = totalFloatingProfit + totalFloatingLoss;
  return {
    totalOpenPositions: positions.length,
    totalBuyPositions: totalBuy,
    totalSellPositions: totalSell,
    totalFloatingProfit,
    totalFloatingLoss,
    netFloatingPnl,
    totalPendingOrders: pendingOrders.length,
    accounts: [...byAccount.entries()].map(([accountId, stats]) => ({ accountId, ...stats })),
  };
}