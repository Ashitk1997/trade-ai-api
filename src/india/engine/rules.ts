import { istClock, SQUARE_OFF } from '../market/session';
import { ExitReason, Trade } from './schemas';

type Levels = Pick<
  Trade, 'side' | 'entryType' | 'spotEntry' | 'spotStop' | 'spotTarget1' | 'spotTarget' | 'target1Done' | 'tradingDay'
  | 'trailStartR' | 'trailDistanceR' | 'trailRemoveTarget' | 'trailStop'
>;
type StopLevels = Pick<Levels, 'side' | 'spotEntry' | 'spotStop' | 'target1Done' | 'trailStop'>;

const reached = (side: 'BUY' | 'SELL', spot: number, level: number) => (side === 'BUY' ? spot >= level : spot <= level);
const ahead = (side: 'BUY' | 'SELL', level: number, than: number) => (side === 'BUY' ? level > than : level < than);
/** After the first target the stop is at the entry. A trailing stop counts once it is beyond that. */
export function currentStop(trade: StopLevels): number {
  const stop = trade.target1Done ? trade.spotEntry : trade.spotStop;
  return trade.trailStop !== undefined && ahead(trade.side, trade.trailStop, stop) ? trade.trailStop : stop;
}
const trailing = (trade: StopLevels) => trade.trailStop !== undefined && currentStop(trade) === trade.trailStop;

/**
 * The trailing stop after the index was at `best`, or undefined when it does not move. R is the distance from the
 * entry to the strategy's stop. Once the profit is `trailStartR` R, the stop follows the best price at `trailDistanceR`
 * R behind. It never moves back.
 */
export function nextTrailStop(trade: Levels, best: number | undefined): number | undefined {
  if (best === undefined || trade.trailDistanceR === undefined) return undefined;
  const sign = trade.side === 'BUY' ? 1 : -1;
  const risk = Math.abs(trade.spotEntry - trade.spotStop);
  if ((best - trade.spotEntry) * sign < (trade.trailStartR ?? 0) * risk) return undefined;
  const stop = Math.round((best - sign * trade.trailDistanceR * risk) * 100) / 100;
  return ahead(trade.side, stop, currentStop(trade)) ? stop : undefined;
}
const stopped = (trade: Levels, spot: number) =>
  (trade.side === 'BUY' ? spot <= currentStop(trade) : spot >= currentStop(trade));

/** STOP: the index breaks through the entry. LIMIT: the index comes back to it. */
export function entryReached(trade: Pick<Levels, 'side' | 'entryType' | 'spotEntry'>, spot: number): boolean {
  if (trade.entryType === 'LIMIT') return trade.side === 'BUY' ? spot <= trade.spotEntry : spot >= trade.spotEntry;
  return reached(trade.side, spot, trade.spotEntry);
}

/** What to do with a setup that is waiting for the index to reach its entry. */
export function decideWaiting(trade: Levels, spot: number | undefined, now: number): 'ENTER' | 'WAIT' | ExitReason {
  const clock = istClock(now);
  if (trade.tradingDay !== clock.day || clock.seconds >= SQUARE_OFF) return 'SESSION_END';
  if (spot === undefined) return 'WAIT';
  if (stopped(trade, spot)) return 'INVALIDATED';
  // A limit order keeps waiting when the index runs away from it.
  if (trade.entryType !== 'LIMIT' && reached(trade.side, spot, trade.spotTarget)) return 'MISSED';
  return entryReached(trade, spot) ? 'ENTER' : 'WAIT';
}

/** Why an open option must be sold now, or null to hold. Stop and target are index levels. */
export function decideExit(
  trade: Levels & Pick<Trade, 'exitRequested'>,
  spot: number | undefined,
  now: number,
): ExitReason | null {
  const clock = istClock(now);
  if (trade.exitRequested) return 'MANUAL';
  if (trade.tradingDay !== clock.day) return 'LATE_SQUARE_OFF';
  if (spot !== undefined && stopped(trade, spot)) {
    return trailing(trade) ? 'TRAILING_STOP' : trade.target1Done ? 'BREAKEVEN' : 'STOP_LOSS';
  }
  // Without a target only the stop or 15:15 ends the trade.
  if (spot !== undefined && !trade.trailRemoveTarget && reached(trade.side, spot, trade.spotTarget)) return 'TARGET';
  return clock.seconds >= SQUARE_OFF ? 'SQUARE_OFF' : null;
}

/** True when half of the position must be sold now. Ask decideExit first: a full exit comes before this. */
export function firstTargetReached(trade: Levels, spot: number | undefined): boolean {
  return spot !== undefined && trade.spotTarget1 !== undefined && !trade.target1Done
    && reached(trade.side, spot, trade.spotTarget1);
}
