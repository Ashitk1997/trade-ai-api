import type { Setup } from './strategy.types';

/** Targets a user can choose, in R (entry to SL, in index points); 0 = the strategy's own target. */
export const TARGET_CHOICES = [0, 1, 2, 3, 4, 5] as const;

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The setup with the user's SL (index points from the entry) and target. Used by the live engine and the backtest, so
 * they stay equal. The entry does not change, and a setup that waits is still cancelled at the strategy's own SL
 * (`cancelAt`), so another SL does not change which trades are entered. Without a chosen target the strategy's own ratio is kept on
 * the new SL. A first target (half sold) stays when it is nearer; at or beyond the target everything is sold there.
 * `slTrail`: every trade has a first target. A strategy with only one target gets it halfway to that target, one without
 * a target at 1:1. There half of the lots is sold (whole lots; 1 lot is held) and the SL moves to the entry.
 */
export function withLevels(setup: Setup, { stopPoints, targetR, slTrail }: { stopPoints?: number; targetR?: number; slTrail?: boolean }): Setup {
  if (!stopPoints && !targetR && !slTrail) return setup;
  const sign = setup.side === 'BUY' ? 1 : -1;
  const ownRisk = Math.abs(setup.entry - setup.stopLoss);
  const risk = stopPoints || ownRisk;
  /** A level of the strategy, as far away in R as it was. */
  const scaled = (level: number | undefined) => (level === undefined ? undefined
    : !stopPoints ? level : round(setup.entry + sign * risk * round(((level - setup.entry) * sign) / ownRisk)));
  const target = targetR ? round(setup.entry + sign * risk * targetR) : scaled(setup.target);
  const target1 = scaled(setup.target1);
  const keepsFirst = target1 !== undefined && (target === undefined || (target - target1) * sign > 0);
  const { side, entryType, entry, barTime } = setup;
  const step = keepsFirst ? target1
    : slTrail ? round(target === undefined ? entry + sign * risk : (entry + target) / 2) : undefined;
  return {
    side, ...(entryType ? { entryType } : {}), entry, barTime,
    stopLoss: stopPoints ? round(entry - sign * stopPoints) : setup.stopLoss,
    ...(stopPoints ? { cancelAt: setup.stopLoss } : {}),
    ...(target === undefined ? {} : { target }),
    ...(step === undefined ? {} : { target1: step }),
  };
}
