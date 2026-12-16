import { normalizeReentrySlRows } from '../auto-trade/reentry-sl-by-symbol.util';
import { Types } from 'mongoose';
import type { TelegramUserLink } from './schemas/telegram-user-link.schema';
import type { TelegramAccountProfitProtectSettings } from './telegram-profit-protect.types';
import { normalizeProfitProtectSettings as normalizePp } from './telegram-profit-protect.util';
import type { LossGuardSettings } from '../auto-trade/loss-guard.util';

export type TelegramAutoTradeTarget = {
  accountId: string;
  volume: number;
  profitProtect?: TelegramAccountProfitProtectSettings;
  smartOrder?: { stopLossPoints: number; takeProfitPoints: number };
};

function clampVolume(volume: number | undefined): number {
  return Math.min(100, Math.max(0.01, volume ?? 0.01));
}

export function resolveTelegramAutoTradeTargets(link: TelegramUserLink): TelegramAutoTradeTarget[] {
  const rows = link.autoTradeAccounts ?? [];
  if (rows.length > 0) {
    const seen = new Set<string>();
    const targets: TelegramAutoTradeTarget[] = [];
    for (const row of rows) {
      if (!row?.accountId) continue;
      const accountId = String(row.accountId);
      if (seen.has(accountId)) continue;
      seen.add(accountId);
      targets.push({
        accountId,
        volume: clampVolume(row.volume),
        profitProtect: normalizePp(row.profitProtect),
      });
    }
    return targets;
  }
  if (link.autoTradeAccountId) {
    return [
      {
        accountId: String(link.autoTradeAccountId),
        volume: clampVolume(link.autoTradeVolume),
        profitProtect: { ...normalizePp(undefined) },
      },
    ];
  }
  return [];
}

export type AutoTradeAccountSmartOrderInput = {
  enabled?: boolean;
  volume?: number;
  stopLossPoints?: number;
  takeProfitPoints?: number;
};

export type AutoTradeAccountVolumeInput = {
  accountId: string;
  volume: number;
  profitProtect?: Partial<Omit<TelegramAccountProfitProtectSettings, 'lossGuard'>> & {
    enabled?: boolean;
    lossGuard?: Partial<LossGuardSettings> | null;
  };
  smartOrder?: AutoTradeAccountSmartOrderInput;
};

export function normalizeAutoTradeAccountRows(
  input: AutoTradeAccountVolumeInput[],
  /**
   * Rows saved now. Older apps send no profitProtect: the account then keeps its stored protection
   * (it used to be switched off). Without reEntrySlBySymbol it keeps its stored list.
   */
  stored?: ReadonlyArray<{ accountId: unknown; profitProtect?: AutoTradeAccountVolumeInput['profitProtect'] }> | null,
): Array<{
  accountId: Types.ObjectId;
  volume: number;
  profitProtect?: TelegramUserLink['autoTradeAccounts'][0]['profitProtect'];
  smartOrder?: TelegramUserLink['autoTradeAccounts'][0]['smartOrder'];
}> {
  const seen = new Set<string>();
  const rows: Array<{
    accountId: Types.ObjectId;
    volume: number;
    profitProtect?: TelegramUserLink['autoTradeAccounts'][0]['profitProtect'];
    smartOrder?: TelegramUserLink['autoTradeAccounts'][0]['smartOrder'];
  }> = [];
  for (const row of input) {
    const id = row.accountId?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const storedPp = stored?.find((s) => String(s.accountId) === id)?.profitProtect;
    const inputPp = row.profitProtect ?? storedPp;
    const pp = normalizePp(
      inputPp
        ? {
            enabled: Boolean(inputPp.enabled),
            bookPct: inputPp.bookPct,
            bookRetracePct: inputPp.bookRetracePct,
            bookVolumePct: inputPp.bookVolumePct,
            fullCloseRetracePct: inputPp.fullCloseRetracePct,
            minPeakPoints: inputPp.minPeakPoints,
            minPeakMode: inputPp.minPeakMode,
            minRiskPct: inputPp.minRiskPct,
            reEntryEnabled: inputPp.reEntryEnabled,
            reEntryUseLastBookVolume: inputPp.reEntryUseLastBookVolume,
            reEntrySlPoints: inputPp.reEntrySlPoints,
            maxCycles: inputPp.maxCycles,
            untilTpOnly: inputPp.untilTpOnly,
            oppositeFilter: inputPp.oppositeFilter,
            targetLadderEnabled: inputPp.targetLadderEnabled,
            targetLadderTp1Pct: inputPp.targetLadderTp1Pct,
            targetLadderTp2Pct: inputPp.targetLadderTp2Pct,
            lossGuard: inputPp.lossGuard,
          }
        : undefined,
    );
    const reEntrySlBySymbol = normalizeReentrySlRows(
      row.profitProtect?.reEntrySlBySymbol
        ?? storedPp?.reEntrySlBySymbol,
    );
    const lossGuardOn = Boolean(pp.lossGuard?.enabled);
    const smartEnabled = Boolean(row.smartOrder?.enabled);
    const slPts = row.smartOrder?.stopLossPoints;
    const tpPts = row.smartOrder?.takeProfitPoints;
    let smartOrder: TelegramUserLink['autoTradeAccounts'][0]['smartOrder'] | undefined;
    if (smartEnabled) {
      const smartVol = row.smartOrder?.volume;
      smartOrder = {
        enabled: true,
        ...(smartVol != null && smartVol >= 0.01 ? { volume: clampVolume(smartVol) } : {}),
        stopLossPoints: slPts,
        takeProfitPoints: tpPts,
      };
    } else if (row.smartOrder && row.smartOrder.enabled === false) {
      smartOrder = { enabled: false };
    }

    rows.push({
      accountId: new Types.ObjectId(id),
      volume: clampVolume(row.volume),
      ...(pp.enabled || lossGuardOn || reEntrySlBySymbol?.length
        ? {
            profitProtect: {
              enabled: pp.enabled,
              bookPct: pp.bookPct,
              bookRetracePct: pp.bookRetracePct,
              bookVolumePct: pp.bookVolumePct,
              fullCloseRetracePct: pp.fullCloseRetracePct,
              minPeakPoints: pp.minPeakPoints,
              minPeakMode: pp.minPeakMode,
              minRiskPct: pp.minRiskPct,
              reEntryEnabled: pp.reEntryEnabled,
              reEntryUseLastBookVolume: pp.reEntryUseLastBookVolume,
              reEntrySlPoints: pp.reEntrySlPoints,
              ...(reEntrySlBySymbol ? { reEntrySlBySymbol } : {}),
              maxCycles: pp.maxCycles,
              untilTpOnly: pp.untilTpOnly,
              oppositeFilter: pp.oppositeFilter,
              targetLadderEnabled: pp.targetLadderEnabled,
              targetLadderTp1Pct: pp.targetLadderTp1Pct,
              targetLadderTp2Pct: pp.targetLadderTp2Pct,
              ...(lossGuardOn ? { lossGuard: pp.lossGuard } : {}),
            },
          }
        : {}),
      ...(smartOrder ? { smartOrder } : {}),
    });
  }
  return rows;
}

export function syncLegacySmartOrdersFromAccountRows(
  rows: Array<{ accountId: Types.ObjectId; volume: number; smartOrder?: TelegramUserLink['autoTradeAccounts'][0]['smartOrder'] }>,
): TelegramUserLink['smartOrders'] {
  return rows
    .filter(
      (row) =>
        row.smartOrder?.enabled
        && (row.smartOrder.stopLossPoints ?? 0) > 0
        && (row.smartOrder.takeProfitPoints ?? 0) > 0,
    )
    .map((row) => ({
      accountId: row.accountId,
      volume:
        row.smartOrder?.volume != null && row.smartOrder.volume >= 0.01
          ? row.smartOrder.volume
          : row.volume,
      stopLossPoints: row.smartOrder!.stopLossPoints!,
      takeProfitPoints: row.smartOrder!.takeProfitPoints!,
    }));
}