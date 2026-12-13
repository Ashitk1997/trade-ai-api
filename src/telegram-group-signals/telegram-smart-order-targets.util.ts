import type { TelegramUserLink } from './schemas/telegram-user-link.schema';
import type { TelegramAutoTradeTarget } from './telegram-auto-trade-targets.util';

export function resolveSmartOrderExecutionTargets(
  link: TelegramUserLink,
  targets: TelegramAutoTradeTarget[],
): TelegramAutoTradeTarget[] | { error: string } {
  const byId = new Map(targets.map((target) => [target.accountId, target]));
  const fromRows: TelegramAutoTradeTarget[] = [];
  for (const row of link.autoTradeAccounts ?? []) {
    if (!row?.accountId) continue;
    const accountId = String(row.accountId);
    const base = byId.get(accountId);
    const smart = row.smartOrder;
    if (!base || !smart?.enabled) continue;
    const stopLossPoints = smart.stopLossPoints ?? 0;
    const takeProfitPoints = smart.takeProfitPoints ?? 0;
    if (!(stopLossPoints > 0) || !(takeProfitPoints > 0)) continue;
    const smartVolume =
      smart.volume != null && smart.volume >= 0.01 ? smart.volume : base.volume;
    fromRows.push({
      ...base,
      volume: smartVolume,
      smartOrder: { stopLossPoints, takeProfitPoints },
    });
  }
  if (fromRows.length > 0) return fromRows;

  const orders = link.smartOrders ?? [];
  const legacy = orders.flatMap((order) => {
    const accountId = String(order.accountId);
    const account = byId.get(accountId);
    return account
      ? [
          {
            ...account,
            volume: order.volume,
            smartOrder: {
              stopLossPoints: order.stopLossPoints,
              takeProfitPoints: order.takeProfitPoints,
            },
          },
        ]
      : [];
  });
  if (legacy.length === 0) {
    return [];
  }
  if (legacy.length !== orders.length) {
    return {
      error: 'Smart Order skipped: configure orders only for selected auto-trade accounts.',
    };
  }
  return legacy;
}