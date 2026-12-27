import { istClock, SQUARE_OFF } from '../market/session';
import { ExitReason, Trade } from './schemas';

type Levels = Pick<
  Trade, 'side' | 'entryType' | 'spotEntry' | 'spotStop' | 'spotTarget1' | 'spotTarget' | 'target1Done' | 'tradingDay'
  | 'spotCancel' | 'trailStartR' | 'trailDistanceR' | 'trailRemoveTarget' | 'trailStop'
>;
type StopLevels = Pick<Levels, 'side' | 'spotEntry' | 'spotStop' | 'target1Done' | 'trailStop'>;

const reached = (side: 'BUY' | 'SELL', spot: number, level: number | undefined) =>
  level !== undefined && (side === 'BUY' ? spot >= level : spot <= level);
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

/** STOP: the index breaks through the entry. LIMIT: the index comes back to it. MARKET: at once. */
export function entryReached(trade: Pick<Levels, 'side' | 'entryType' | 'spotEntry'>, spot: number): boolean {
  if (trade.entryType === 'MARKET') return true;
  if (trade.entryType === 'LIMIT') return trade.side === 'BUY' ? spot <= trade.spotEntry : spot >= trade.spotEntry;
  return reached(trade.side, spot, trade.spotEntry);
}

/**
 * No chasing: a breakout (STOP) entry is not bought while the index is already this share of the way from the entry
 * to the target; the setup keeps waiting and is bought when the index comes back between the entry and that line.
 * The SL, the target (MISSED) and 3:15 still end it as before. 0.5 = halfway (1:1 with a 1:2 target).
 *
 * To remove the rule: set INDIA_ENTRY_CHASE_LIMIT=off (or 0) in the API and worker .env and restart them. Backtests
 * read the same value, so they keep matching live trading. Read at each call, so tests can change it.
 */
export const DEFAULT_ENTRY_CHASE_LIMIT = 0.5;
export function entryChaseLimit(): number | undefined {
  const raw = (process.env.INDIA_ENTRY_CHASE_LIMIT ?? '').trim().toLowerCase();
  if (raw === '') return DEFAULT_ENTRY_CHASE_LIMIT;
  if (raw === 'off' || raw === 'false' || raw === 'none') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 && value < 1 ? value : value === 0 ? undefined : DEFAULT_ENTRY_CHASE_LIMIT;
}

/** The index level past which a breakout entry waits (see entryChaseLimit); undefined when the rule is off or for LIMIT. */
export function entryChaseLevel(trade: Pick<Levels, 'side' | 'entryType' | 'spotEntry' | 'spotTarget'>): number | undefined {
  const limit = entryChaseLimit();
  if (limit === undefined || trade.spotTarget === undefined || trade.entryType === 'LIMIT' || trade.entryType === 'MARKET') return undefined;
  return trade.spotEntry + (trade.spotTarget - trade.spotEntry) * limit;
}

/** True when the index has broken the entry but is already past the chase line: wait for it to come back. */
export function chasing(trade: Pick<Levels, 'side' | 'entryType' | 'spotEntry' | 'spotTarget'>, spot: number): boolean {
  const level = entryChaseLevel(trade);
  return level !== undefined && reached(trade.side, spot, level);
}

/** What to do with a setup that is waiting for the index to reach its entry. */
export function decideWaiting(trade: Levels, spot: number | undefined, now: number): 'ENTER' | 'WAIT' | ExitReason {
  const clock = istClock(now);
  if (trade.tradingDay !== clock.day || clock.seconds >= SQUARE_OFF) return 'SESSION_END';
  if (spot === undefined) return 'WAIT';
  // The strategy's own SL cancels, also when the user chose another SL.
  const cancelAt = trade.spotCancel ?? currentStop(trade);
  if (trade.side === 'BUY' ? spot <= cancelAt : spot >= cancelAt) return 'INVALIDATED';
  // A limit order keeps waiting when the index runs away from it; a market order is bought at once.
  if (trade.entryType !== 'LIMIT' && trade.entryType !== 'MARKET' && reached(trade.side, spot, trade.spotTarget)) return 'MISSED';
  if (chasing(trade, spot)) return 'WAIT';
  if (!entryReached(trade, spot)) return 'WAIT';
  // Jumped over the entry and beyond the chosen SL: buying now would only be sold at once.
  return stopped(trade, spot) ? 'INVALIDATED' : 'ENTER';
}

/** Why an open option must be sold now, or null to hold. Stop and target are index levels. */
export function decideExit(
  trade: Levels & Pick<Trade, 'exitRequested'> & Partial<Pick<Trade, 'reversed' | 'partExit'>>,
  spot: number | undefined,
  now: number,
): ExitReason | null {
  const clock = istClock(now);
  if (trade.exitRequested) return trade.reversed ? 'REVERSED' : 'MANUAL';
  if (trade.tradingDay !== clock.day) return 'LATE_SQUARE_OFF';
  if (spot !== undefined && stopped(trade, spot)) {
    return trailing(trade) ? 'TRAILING_STOP' : trade.target1Done ? 'BREAKEVEN' : 'STOP_LOSS';
  }
  // Without a target only the stop or 15:15 ends the trade.
  if (spot !== undefined && !trade.trailRemoveTarget && reached(trade.side, spot, trade.spotTarget)) return 'TARGET';
  if (clock.seconds >= SQUARE_OFF) return 'SQUARE_OFF';
  return (trade.partExit as ExitReason | undefined) ?? null;
}

/** True when half of the position must be sold now. Ask decideExit first: a full exit comes before this. */
export function firstTargetReached(trade: Levels, spot: number | undefined): boolean {
  return spot !== undefined && trade.spotTarget1 !== undefined && !trade.target1Done
    && reached(trade.side, spot, trade.spotTarget1);
}
