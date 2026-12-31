import type { AlertSettingsDocument } from './schemas/alert-settings.schema';

export function serializeAlertSettings(doc: AlertSettingsDocument) {
  const lean = doc.toObject({ versionKey: false }) as Record<string, unknown>;
  const rows = (lean.mt5AutoTradeAccounts as Array<Record<string, unknown>> | undefined) ?? [];
  return {
    ...lean,
    slTrail: Boolean(lean.slTrail),
    mt5AutoTradeEnabled: Boolean(lean.mt5AutoTradeEnabled),
    mt5AutoTradeEveryAlert: Boolean(lean.mt5AutoTradeEveryAlert),
    mt5AutoTradeAccounts: rows.map(row => ({
      accountId: String(row.accountId),
      volume: Number(row.volume) || 0.01,
      profitProtect: row.profitProtect,
    })),
    mt5AutoTradeDailyMinProfitUsd: Number(lean.mt5AutoTradeDailyMinProfitUsd) || 0,
    mt5AutoTradeDailyMinProfitApproachUsd: Number(lean.mt5AutoTradeDailyMinProfitApproachUsd) || 0,
    mt5AutoTradeDailyGate: Array.isArray(lean.mt5AutoTradeDailyGate)
      ? (lean.mt5AutoTradeDailyGate as Array<Record<string, unknown>>).map((g) => ({
          accountId: String(g.accountId ?? ''),
          istDay: String(g.istDay ?? ''),
          minProfitMet: Boolean(g.minProfitMet),
          floorGuardActive: Boolean(g.floorGuardActive ?? g.stopped),
          stopReason: g.stopReason ? String(g.stopReason) : undefined,
        }))
      : [],
  };
}