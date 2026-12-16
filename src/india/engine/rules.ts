import { istClock, SQUARE_OFF } from '../market/session';
import { ExitReason, Trade } from './schemas';

type Levels = Pick<Trade, 'side' | 'spotEntry' | 'spotStop' | 'spotTarget' | 'tradingDay'>;

const reached = (side: 'BUY' | 'SELL', spot: number, level: number) => (side === 'BUY' ? spot >= level : spot <= level);
const stopped = (trade: Levels, spot: number) =>
  trade.side === 'BUY' ? spot <= trade.spotStop : spot >= trade.spotStop;

/** What to do with a setup that is waiting for the index to reach its entry. */
export function decideWaiting(trade: Levels, spot: number | undefined, now: number): 'ENTER' | 'WAIT' | ExitReason {
  const clock = istClock(now);
  if (trade.tradingDay !== clock.day || clock.seconds >= SQUARE_OFF) return 'SESSION_END';
  if (spot === undefined) return 'WAIT';
  if (stopped(trade, spot)) return 'INVALIDATED';
  if (reached(trade.side, spot, trade.spotTarget)) return 'MISSED';
  return reached(trade.side, spot, trade.spotEntry) ? 'ENTER' : 'WAIT';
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
  if (spot !== undefined && stopped(trade, spot)) return 'STOP_LOSS';
  if (spot !== undefined && reached(trade.side, spot, trade.spotTarget)) return 'TARGET';
  return clock.seconds >= SQUARE_OFF ? 'SQUARE_OFF' : null;
}
