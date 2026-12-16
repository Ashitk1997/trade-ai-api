import type { TelegramAccountProfitProtectSettings } from '../../telegram-group-signals/telegram-profit-protect.types';
import { normalizeReentrySlRows } from '../../auto-trade/reentry-sl-by-symbol.util';
import { normalizeLossGuard, type LossGuardSettings } from '../../auto-trade/loss-guard.util';

/** Default profit protect for Fusion MT5 — risk-based gate + TP1/TP2 ladder from alert levels. */
export const FUSION_AI_PROFIT_PROTECT_DEFAULTS: TelegramAccountProfitProtectSettings = {
  enabled: true,
  bookPct: 75,
  bookVolumePct: 50,
  fullCloseRetracePct: 40,
  minPeakPoints: 10,
  minPeakMode: 'RISK_PCT',
  minRiskPct: 50,
  reEntryEnabled: false,
  reEntryUseLastBookVolume: true,
  reEntrySlPoints: 10,
  maxCycles: 0,
  untilTpOnly: true,
  oppositeFilter: true,
  targetLadderEnabled: true,
  targetLadderTp1Pct: 25,
  targetLadderTp2Pct: 25,
};

export function fusionAiProfitProtect(
  raw?: Partial<Omit<TelegramAccountProfitProtectSettings, 'lossGuard'>> & {
    enabled?: boolean;
    lossGuard?: Partial<LossGuardSettings> | null;
  },
): TelegramAccountProfitProtectSettings {
  const enabled = raw?.enabled !== false;
  const lossGuard = normalizeLossGuard(raw?.lossGuard);
  const rows = normalizeReentrySlRows(raw?.reEntrySlBySymbol);
  const bySymbol = rows ? { reEntrySlBySymbol: rows } : {};
  if (!enabled) {
    return { ...FUSION_AI_PROFIT_PROTECT_DEFAULTS, ...bySymbol, enabled: false, lossGuard };
  }
  return {
    lossGuard,
    ...FUSION_AI_PROFIT_PROTECT_DEFAULTS,
    enabled: true,
    bookPct: raw?.bookPct ?? FUSION_AI_PROFIT_PROTECT_DEFAULTS.bookPct,
    bookVolumePct: raw?.bookVolumePct ?? FUSION_AI_PROFIT_PROTECT_DEFAULTS.bookVolumePct,
    fullCloseRetracePct: raw?.fullCloseRetracePct ?? FUSION_AI_PROFIT_PROTECT_DEFAULTS.fullCloseRetracePct,
    minPeakMode: raw?.minPeakMode ?? 'RISK_PCT',
    minRiskPct: raw?.minRiskPct ?? FUSION_AI_PROFIT_PROTECT_DEFAULTS.minRiskPct,
    targetLadderEnabled: raw?.targetLadderEnabled ?? true,
    targetLadderTp1Pct: raw?.targetLadderTp1Pct ?? 25,
    targetLadderTp2Pct: raw?.targetLadderTp2Pct ?? 25,
    untilTpOnly: raw?.untilTpOnly ?? true,
    oppositeFilter: raw?.oppositeFilter ?? true,
    reEntryEnabled: raw?.reEntryEnabled === true,
    maxCycles: raw?.reEntryEnabled === true ? (raw?.maxCycles ?? 1) : 0,
    reEntrySlPoints: raw?.reEntrySlPoints ?? FUSION_AI_PROFIT_PROTECT_DEFAULTS.reEntrySlPoints,
    reEntryUseLastBookVolume: raw?.reEntryUseLastBookVolume ?? true,
    bookRetracePct: raw?.bookRetracePct,
    ...bySymbol,
  };
}