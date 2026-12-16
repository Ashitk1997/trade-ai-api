import { istClock, SQUARE_OFF } from '../market/session';
import { ExitReason, Trade } from './schemas';

type Levels = Pick<
  Trade, 'side' | 'entryType' | 'spotEntry' | 'spotStop' | 'spotTarget1' | 'spotTarget' | 'target1Done' | 'tradingDay'
>;

const reached = (side: 'BUY' | 'SELL', spot: number, level: number) => (side === 'BUY' ? spot >= level : spot <= level);
/** After the first target the stop is at the entry. */
export const currentStop = (trade: Pick<Levels, 'spotEntry' | 'spotStop' | 'target1Done'>) =>
  (trade.target1Done ? trade.spotEntry : trade.spotStop);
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
  if (spot !== undefined && stopped(trade, spot)) return trade.target1Done ? 'BREAKEVEN' : 'STOP_LOSS';
  if (spot !== undefined && reached(trade.side, spot, trade.spotTarget)) return 'TARGET';
  return clock.seconds >= SQUARE_OFF ? 'SQUARE_OFF' : null;
}

/** True when half of the position must be sold now. Ask decideExit first: a full exit comes before this. */
export function firstTargetReached(trade: Levels, spot: number | undefined): boolean {
  return spot !== undefined && trade.spotTarget1 !== undefined && !trade.target1Done
    && reached(trade.side, spot, trade.spotTarget1);
}
