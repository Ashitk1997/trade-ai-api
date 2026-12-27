import type { Setup } from './strategy.types';

/** Targets a user can choose, in R (entry to SL, in index points); 0 = the strategy's own target. */
export const TARGET_CHOICES = [0, 1, 2, 3, 4, 5] as const;

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The setup with the user's SL (index points from the entry) and target. Used by the live engine and the backtest, so
 * they stay equal. The entry does not change, and a setup that waits is still cancelled at the strategy's own SL
 * (`cancelAt`), so another SL does not change which trades are entered. Without a chosen target the strategy's own ratio is kept on
 * the new SL. A first target (half sold) stays when it is nearer; at or beyond the target everything is sold there.
 */
export function withLevels(setup: Setup, { stopPoints, targetR }: { stopPoints?: number; targetR?: number }): Setup {
  if (!stopPoints && !targetR) return setup;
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
  return {
    side, ...(entryType ? { entryType } : {}), entry, barTime,
    stopLoss: stopPoints ? round(entry - sign * stopPoints) : setup.stopLoss,
    ...(stopPoints ? { cancelAt: setup.stopLoss } : {}),
    ...(target === undefined ? {} : { target }),
    ...(keepsFirst ? { target1 } : {}),
  };
}
