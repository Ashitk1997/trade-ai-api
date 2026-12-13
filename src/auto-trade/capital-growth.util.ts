import { StrategyId } from '../strategies/strategy.types';
import { GOLD_1000_CHALLENGE_PLAN } from './gold-1000-challenge.util';

export const DEFAULT_CAPITAL_GROWTH_MIN_PROFIT_USD = 1;
export const DEFAULT_CAPITAL_GROWTH_MAX_OPEN = 5;
export const DEFAULT_CAPITAL_GROWTH_BASE_LOT = 0.01;
export const CAPITAL_GROWTH_FALLBACK_EQUITY_USD = 100;

function roundLot(value: number): number {
  return Math.round(value * 100) / 100;
}

export type CapitalGrowthSessionFields = {
  enableCapitalGrowthMode?: boolean;
  capitalGrowthMinProfitUsd?: number;
  capitalGrowthMaxOpen?: number;
  capitalGrowthBaseLot?: number;
  /** When true, lot steps up with broker equity (challenge table). Default false = fixed base lot. */
  capitalGrowthEquityLotTiers?: boolean;
  /** When true: flat slots re-scan fast + M5 momentum robot entries (default ON with growth). */
  capitalGrowthContinuousEntry?: boolean;
  /** Close entire growth basket when live M5 flips opposite ~18s (MRPC growth). */
  capitalGrowthAutoFlip?: boolean;
  takeProfitMoney?: number;
};

export const CAPITAL_GROWTH_AUTO_FLIP_CONFIRM_MS = 18_000;

export function defaultCapitalGrowthEnabled(strategyId: StrategyId | string | undefined): boolean {
  return strategyId === 'XAUUSD_MRPC_SCALP';
}

export function capitalGrowthActive(session: CapitalGrowthSessionFields): boolean {
  return session.enableCapitalGrowthMode === true;
}

export function capitalGrowthAllowsConcurrentEntries(session: CapitalGrowthSessionFields): boolean {
  return capitalGrowthActive(session);
}

export function capitalGrowthContinuousEntryEnabled(session: CapitalGrowthSessionFields): boolean {
  if (!capitalGrowthActive(session)) return false;
  return session.capitalGrowthContinuousEntry !== false;
}

export function capitalGrowthAutoFlipEnabled(session: CapitalGrowthSessionFields): boolean {
  if (!capitalGrowthActive(session)) return false;
  return session.capitalGrowthAutoFlip !== false;
}

export function resolveCapitalGrowthEquityUsd(
  account: { equity?: number; balance?: number },
  fallback = CAPITAL_GROWTH_FALLBACK_EQUITY_USD,
): number {
  const raw = account.equity ?? account.balance;
  if (raw !== undefined && Number.isFinite(raw) && raw > 0) return raw;
  return fallback;
}

/** Lot scales with equity using the same balance tiers as the $100→$1000 challenge table. */
export function resolveCapitalGrowthLot(equityUsd: number, baseLot = DEFAULT_CAPITAL_GROWTH_BASE_LOT): number {
  const balance = Math.max(0, equityUsd);
  let lot = Math.max(0.01, baseLot);
  for (const row of GOLD_1000_CHALLENGE_PLAN) {
    if (balance >= row.targetBalanceUsd) lot = Math.max(lot, row.lotSize);
  }
  return roundLot(Math.min(lot, 100));
}

/** Live order size: base lot by default (0.01); optional equity tiers when enabled on session. */
export function resolveCapitalGrowthOrderLot(
  session: CapitalGrowthSessionFields,
  account?: { equity?: number; balance?: number },
): number {
  const base = Math.max(0.01, session.capitalGrowthBaseLot ?? DEFAULT_CAPITAL_GROWTH_BASE_LOT);
  if (!session.capitalGrowthEquityLotTiers) return roundLot(base);
  const equity = resolveCapitalGrowthEquityUsd(account ?? {});
  return resolveCapitalGrowthLot(equity, base);
}

export function capitalGrowthMaxOpen(session: CapitalGrowthSessionFields): number {
  return Math.max(1, Math.min(20, Math.floor(session.capitalGrowthMaxOpen ?? DEFAULT_CAPITAL_GROWTH_MAX_OPEN)));
}

export function resolveCapitalGrowthMoneyTarget(session: CapitalGrowthSessionFields): number {
  if (!capitalGrowthActive(session)) return session.takeProfitMoney ?? 0;
  const floor = session.capitalGrowthMinProfitUsd ?? DEFAULT_CAPITAL_GROWTH_MIN_PROFIT_USD;
  const configured = session.takeProfitMoney ?? 0;
  return Math.max(floor, configured);
}

export function capitalGrowthCanAddEntry(
  session: CapitalGrowthSessionFields,
  signal: 'BUY' | 'SELL' | 'HOLD' | undefined,
  openBotPositions: Array<{ side: string }>,
): boolean {
  if (!capitalGrowthActive(session)) return false;
  if (signal !== 'BUY' && signal !== 'SELL') return false;
  return openBotPositions.length < capitalGrowthMaxOpen(session);
}

/** Each live cycle + save: enforce $ exit, lot size, no trail (so min-$ settings actually run). */
export function applyCapitalGrowthRuntime(
  session: CapitalGrowthSessionFields & {
    enableTargetTrailing?: boolean;
    enableProfitProtect?: boolean;
    enablePyramidLayers?: boolean;
    volume?: number;
  },
  account?: { equity?: number; balance?: number },
): boolean {
  if (!capitalGrowthActive(session)) return false;
  session.enableTargetTrailing = false;
  session.enableProfitProtect = false;
  session.enablePyramidLayers = false;
  session.takeProfitMoney = resolveCapitalGrowthMoneyTarget(session);
  session.volume = resolveCapitalGrowthOrderLot(session, account);
  return true;
}

export function mergeCapitalGrowthDefaultsForSave(
  strategyId: StrategyId | string,
  input: Partial<CapitalGrowthSessionFields>,
  previous?: CapitalGrowthSessionFields | null,
): CapitalGrowthSessionFields {
  const enableCapitalGrowthMode =
    input.enableCapitalGrowthMode
    ?? previous?.enableCapitalGrowthMode
    ?? defaultCapitalGrowthEnabled(strategyId);
  const capitalGrowthMinProfitUsd =
    input.capitalGrowthMinProfitUsd
    ?? previous?.capitalGrowthMinProfitUsd
    ?? DEFAULT_CAPITAL_GROWTH_MIN_PROFIT_USD;
  const capitalGrowthMaxOpen =
    input.capitalGrowthMaxOpen
    ?? previous?.capitalGrowthMaxOpen
    ?? DEFAULT_CAPITAL_GROWTH_MAX_OPEN;
  const capitalGrowthBaseLot =
    input.capitalGrowthBaseLot
    ?? previous?.capitalGrowthBaseLot
    ?? DEFAULT_CAPITAL_GROWTH_BASE_LOT;
  let takeProfitMoney = input.takeProfitMoney ?? previous?.takeProfitMoney ?? 0;
  if (enableCapitalGrowthMode && takeProfitMoney <= 0) {
    takeProfitMoney = capitalGrowthMinProfitUsd;
  }
  return {
    enableCapitalGrowthMode,
    capitalGrowthMinProfitUsd,
    capitalGrowthMaxOpen,
    capitalGrowthBaseLot,
    takeProfitMoney: enableCapitalGrowthMode
      ? Math.max(takeProfitMoney, capitalGrowthMinProfitUsd)
      : takeProfitMoney,
  };
}