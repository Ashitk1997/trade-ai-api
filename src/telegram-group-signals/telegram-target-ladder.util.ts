import type { TelegramAccountProfitProtectSettings } from './telegram-profit-protect.types';
import type { TelegramSignalTradeExecution } from './schemas/telegram-ingested-signal.schema';
import { targetLevelHit } from './tg-exit-classify.util';

export type TargetLadderLeg = {
  targetNum: 1 | 2;
  price: number;
  closePctOfInitial: number;
};

export function maxSignalTargetIndex(targets: Array<{ target: number }>): number {
  if (!targets.length) return 0;
  return Math.max(...targets.map((t) => t.target));
}

/** Lots to close = min(open, pct% of initial entry size). */
export function targetLadderCloseVolume(
  initialLots: number,
  openLots: number,
  pctOfInitial: number,
): number {
  if (initialLots <= 0 || openLots <= 0) return 0;
  const pct = Math.min(100, Math.max(1, Math.round(pctOfInitial))) / 100;
  const slice = Math.round(initialLots * pct * 100) / 100;
  if (slice < 0.01) return 0;
  if (slice >= openLots - 0.000_5) return openLots;
  return Math.min(openLots, slice);
}

export function resolveTargetLadderLeg(
  exec: TelegramSignalTradeExecution,
  settings: TelegramAccountProfitProtectSettings,
  targets: Array<{ target: number; price: number }>,
  direction: 'BUY' | 'SELL',
  mark: number,
): TargetLadderLeg | null {
  if (!settings.targetLadderEnabled) return null;
  const finalIndex = maxSignalTargetIndex(targets);
  if (finalIndex <= 0) return null;

  const t1 = targets.find((t) => t.target === 1);
  const t2 = targets.find((t) => t.target === 2);
  const tp1Pct = settings.targetLadderTp1Pct ?? 25;
  const tp2Pct = settings.targetLadderTp2Pct ?? 25;

  if (
    !exec.ladderTp1ClosedAt &&
    t1 &&
    t1.target < finalIndex &&
    targetLevelHit(direction, mark, t1.price)
  ) {
    return { targetNum: 1, price: t1.price, closePctOfInitial: tp1Pct };
  }
  if (
    exec.ladderTp1ClosedAt &&
    !exec.ladderTp2ClosedAt &&
    t2 &&
    t2.target < finalIndex &&
    targetLevelHit(direction, mark, t2.price)
  ) {
    return { targetNum: 2, price: t2.price, closePctOfInitial: tp2Pct };
  }
  return null;
}

export function normalizeTargetLadderSettings(
  raw: Partial<TelegramAccountProfitProtectSettings>,
  enabled: boolean,
): Pick<
  TelegramAccountProfitProtectSettings,
  'targetLadderEnabled' | 'targetLadderTp1Pct' | 'targetLadderTp2Pct'
> {
  const ladderOn = enabled && raw.targetLadderEnabled === true;
  return {
    targetLadderEnabled: ladderOn,
    targetLadderTp1Pct: Math.min(100, Math.max(1, Math.round(raw.targetLadderTp1Pct ?? 25))),
    targetLadderTp2Pct: Math.min(100, Math.max(1, Math.round(raw.targetLadderTp2Pct ?? 25))),
  };
}