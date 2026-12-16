import type { ManagedTradePlan } from '../auto-trade/auto-trade-trailing.util';
import {
  favorablePointsFromEntry,
  noteFavorablePrice,
  profitProtectLevel,
  resolveProfitProtectMinMfe,
  shouldBookProfitProtect,
} from '../auto-trade/profit-protect.util';
import type { TelegramAccountProfitProtectSettings } from './telegram-profit-protect.types';
import type { TelegramAutoTradeAccountRow } from './schemas/telegram-user-link.schema';
import type { TelegramSignalTradeExecution } from './schemas/telegram-ingested-signal.schema';
import { normalizeTargetLadderSettings } from './telegram-target-ladder.util';
import { normalizeReentrySlRows } from '../auto-trade/reentry-sl-by-symbol.util';
import { normalizeLossGuard, type LossGuardSettings } from '../auto-trade/loss-guard.util';

export const TG_PROFIT_PROTECT_DEFAULTS: TelegramAccountProfitProtectSettings = {
  enabled: false,
  bookPct: 75,
  bookVolumePct: 50,
  fullCloseRetracePct: 40,
  minPeakPoints: 10,
  minPeakMode: 'POINTS',
  minRiskPct: 50,
  reEntryEnabled: true,
  reEntryUseLastBookVolume: true,
  reEntrySlPoints: 10,
  maxCycles: 2,
  untilTpOnly: true,
  oppositeFilter: true,
  targetLadderEnabled: false,
  targetLadderTp1Pct: 25,
  targetLadderTp2Pct: 25,
};

export function normalizeProfitProtectSettings(
  raw?: Partial<Omit<TelegramAccountProfitProtectSettings, 'lossGuard'>> & {
    enabled?: boolean;
    lossGuard?: Partial<LossGuardSettings> | null;
  },
): TelegramAccountProfitProtectSettings {
  const lossGuard = normalizeLossGuard(raw?.lossGuard);
  const rows = normalizeReentrySlRows(raw?.reEntrySlBySymbol);
  const bySymbol = rows ? { reEntrySlBySymbol: rows } : {};
  if (!raw?.enabled) {
    return { ...TG_PROFIT_PROTECT_DEFAULTS, ...bySymbol, enabled: false, lossGuard };
  }
  const bookPct = Math.min(99, Math.max(50, raw.bookPct ?? TG_PROFIT_PROTECT_DEFAULTS.bookPct));
  const bookVolumePct = Math.min(
    100,
    Math.max(1, Math.round(raw.bookVolumePct ?? TG_PROFIT_PROTECT_DEFAULTS.bookVolumePct)),
  );
  const bookRetracePct =
    raw.bookRetracePct !== undefined && raw.bookRetracePct > 0
      ? Math.min(99, Math.max(1, Math.round(raw.bookRetracePct)))
      : undefined;
  let fullCloseRetracePct = Math.min(
    99,
    Math.max(0, Math.round(raw.fullCloseRetracePct ?? TG_PROFIT_PROTECT_DEFAULTS.fullCloseRetracePct)),
  );
  const firstRetrace = bookRetracePct ?? profitProtectRetracePct(bookPct);
  if (fullCloseRetracePct > 0 && fullCloseRetracePct < firstRetrace) {
    fullCloseRetracePct = Math.min(99, firstRetrace + 1);
  }
  return {
    enabled: true,
    bookPct,
    bookRetracePct,
    bookVolumePct,
    fullCloseRetracePct,
    minPeakPoints: Math.max(0, raw.minPeakPoints ?? TG_PROFIT_PROTECT_DEFAULTS.minPeakPoints),
    minPeakMode: raw.minPeakMode === 'RISK_PCT' ? 'RISK_PCT' : 'POINTS',
    minRiskPct: Math.min(99, Math.max(1, Math.round(raw.minRiskPct ?? TG_PROFIT_PROTECT_DEFAULTS.minRiskPct))),
    reEntryEnabled: raw.reEntryEnabled !== false,
    reEntryUseLastBookVolume: raw.reEntryUseLastBookVolume !== false,
    reEntrySlPoints: Math.max(
      0.01,
      raw.reEntrySlPoints ?? TG_PROFIT_PROTECT_DEFAULTS.reEntrySlPoints,
    ),
    maxCycles: Math.max(0, Math.floor(raw.maxCycles ?? TG_PROFIT_PROTECT_DEFAULTS.maxCycles)),
    untilTpOnly: raw.untilTpOnly !== false,
    oppositeFilter: raw.oppositeFilter !== false,
    ...normalizeTargetLadderSettings({ ...raw, lossGuard: undefined }, true),
    ...bySymbol,
    lossGuard,
  };
}

export function profitProtectRetracePct(bookPct: number): number {
  return Math.min(50, Math.max(1, 100 - bookPct));
}

export function resolveTgBookRetracePct(settings: TelegramAccountProfitProtectSettings): number {
  if (settings.bookRetracePct !== undefined && settings.bookRetracePct > 0) {
    return Math.min(99, Math.max(1, settings.bookRetracePct));
  }
  return profitProtectRetracePct(settings.bookPct);
}

export function resolveTgReEntryVolume(
  settings: TelegramAccountProfitProtectSettings,
  accountVolume: number,
  lastBookVolume?: number,
): number {
  const base = accountVolume > 0 ? accountVolume : 0.01;
  if (!settings.reEntryUseLastBookVolume) return Math.min(100, Math.max(0.01, base));
  const booked = lastBookVolume && lastBookVolume > 0 ? lastBookVolume : base;
  return Math.min(100, Math.max(0.01, booked));
}

export function tgExecToManagedPlan(input: {
  exec: TelegramSignalTradeExecution;
  direction: 'BUY' | 'SELL';
  signalSl: number;
  takeProfit?: number;
}): ManagedTradePlan {
  const entry = input.exec.entryPrice ?? 0;
  const sl = input.exec.currentStopLoss ?? input.signalSl;
  const tp = input.takeProfit && input.takeProfit > 0 ? input.takeProfit : entry;
  return {
    ticket: input.exec.tradeTicket,
    side: input.direction,
    entryPrice: entry,
    stopLoss: sl,
    takeProfit1: tp,
    takeProfit2: tp,
    trailStage: 0,
    baselineStopLoss: sl,
    maxFavorablePrice: input.exec.maxFavorablePrice ?? entry,
    profitProtectPeakBooked: input.exec.profitProtectPeakBooked,
    trailStepsApplied: 0,
  };
}

export function updateExecPeak(
  exec: TelegramSignalTradeExecution,
  direction: 'BUY' | 'SELL',
  mark: number,
): void {
  if (!(mark > 0) || !(exec.entryPrice && exec.entryPrice > 0)) return;
  const plan = tgExecToManagedPlan({
    exec,
    direction,
    signalSl: exec.currentStopLoss ?? exec.entryPrice,
  });
  const next = noteFavorablePrice(plan, mark);
  if (next.maxFavorablePrice !== undefined) {
    exec.maxFavorablePrice = next.maxFavorablePrice;
  }
}

export function resolveTgMinPeakMfe(
  plan: ManagedTradePlan,
  settings: TelegramAccountProfitProtectSettings,
  signalSl?: number,
): number {
  if (settings.minPeakMode === 'RISK_PCT') {
    const baselineSl =
      signalSl && signalSl > 0 ? signalSl : (plan.baselineStopLoss ?? plan.stopLoss);
    const gated = resolveProfitProtectMinMfe(
      { ...plan, baselineStopLoss: baselineSl },
      { profitProtectMinRiskPct: settings.minRiskPct },
    );
    return gated > 0 ? gated : 0.01;
  }
  return settings.minPeakPoints > 0 ? settings.minPeakPoints : 0.01;
}

export function shouldTgBookProfit(
  exec: TelegramSignalTradeExecution,
  direction: 'BUY' | 'SELL',
  mark: number,
  settings: TelegramAccountProfitProtectSettings,
  signalSl: number,
  takeProfit?: number,
): boolean {
  if (!settings.enabled || exec.profitProtectPhase !== 'ACTIVE') return false;
  if (!(exec.entryPrice && exec.entryPrice > 0)) return false;
  const plan = tgExecToManagedPlan({ exec, direction, signalSl, takeProfit });
  const retracePct = resolveTgBookRetracePct(settings);
  const minPeak = resolveTgMinPeakMfe(plan, settings, signalSl);
  const gained = favorablePointsFromEntry(plan);
  if (gained <= 0) return false;
  return shouldBookProfitProtect(plan, mark, minPeak, retracePct);
}

export function shouldTgFullCloseFromPeak(
  exec: TelegramSignalTradeExecution,
  direction: 'BUY' | 'SELL',
  mark: number,
  settings: TelegramAccountProfitProtectSettings,
  signalSl: number,
  takeProfit?: number,
): boolean {
  const deep = settings.fullCloseRetracePct ?? 0;
  if (deep <= 0) return false;
  if (!settings.enabled || exec.profitProtectPhase !== 'ACTIVE') return false;
  if (!(exec.entryPrice && exec.entryPrice > 0)) return false;
  const bookRetrace = resolveTgBookRetracePct(settings);
  if (deep <= bookRetrace) return false;
  const plan = tgExecToManagedPlan({ exec, direction, signalSl, takeProfit });
  const minPeak = resolveTgMinPeakMfe(plan, settings, signalSl);
  if (favorablePointsFromEntry(plan) < minPeak) return false;
  const level = profitProtectLevel(plan, deep);
  if (level === null) return false;
  if (direction === 'BUY') return mark <= level;
  return mark >= level;
}

export function tgOppositeMove(
  direction: 'BUY' | 'SELL',
  mark: number,
  signalSl: number,
  enabled: boolean,
): boolean {
  if (!enabled || !(mark > 0) || !(signalSl > 0)) return false;
  if (direction === 'BUY') return mark <= signalSl;
  return mark >= signalSl;
}

/** True when profit protection or the loss guard has something to do for this account. */
export function protectionActive(settings: Pick<TelegramAccountProfitProtectSettings, 'enabled' | 'lossGuard'> | null | undefined): boolean {
  return Boolean(settings?.enabled || settings?.lossGuard?.enabled);
}

export function tgReEntryReady(
  direction: 'BUY' | 'SELL',
  mark: number,
  pivotPrice?: number,
): boolean {
  if (!(mark > 0) || pivotPrice === undefined || !(pivotPrice > 0)) return false;
  if (direction === 'BUY') return mark > pivotPrice;
  return mark < pivotPrice;
}

export function tgReEntryStopLoss(
  direction: 'BUY' | 'SELL',
  entryPrice: number,
  slPoints: number,
): number {
  const pts = Math.max(0.01, slPoints);
  if (direction === 'BUY') return entryPrice - pts;
  return entryPrice + pts;
}

/** Step trail applies only after a partial profit-protect book (runner lots still open). */
export function tgEligibleForRunnerTrail(exec: TelegramSignalTradeExecution): boolean {
  if (exec.tradePending || !(exec.tradeTicket > 0)) return false;
  if (exec.profitProtectPhase !== 'ACTIVE') return false;
  if (exec.profitProtectPeakBooked !== undefined) return true;
  return Boolean(exec.ladderTp1ClosedAt || exec.ladderTp2ClosedAt);
}