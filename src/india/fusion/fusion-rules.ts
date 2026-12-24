import { istClock } from '../market/session';
import type { AlertUntil, IndiaFusionSnapshot } from './fusion.schema';

/** Alert rules shared by the live agent and its backtest. */

const at = (hour: number, minute: number) => (hour * 60 + minute) * 60;
/** Seconds after IST midnight of an "HH:MM" alert end (see ALERT_UNTIL_OPTIONS). */
export const untilSeconds = (until: string) => {
  const [hour, minute] = until.split(':').map(Number);
  return at(hour, minute);
};
/** The first 15 minutes make the opening range; no alert before it is there. */
export const ALERT_FROM = at(9, 30);
/** Two alerts of one index are at least this far apart. */
export const ALERT_GAP_S = 15 * 60;

/**
 * A scan is sent when it is a BUY CE / BUY PE that the previous scan of the index was not, inside alert hours
 * (09:30 to `until`, the owner's alert end), and the index's last alert is at least 15 minutes old.
 */
export function shouldAlert(
  data: Pick<IndiaFusionSnapshot, 'decision' | 'expiryDay'>, previousDecision: string | undefined, lastAlertAt: number | undefined, now: number,
  until: AlertUntil = '15:30',
): boolean {
  if (data.decision === 'WAIT' || data.decision === previousDecision) return false;
  const seconds = istClock(now).seconds;
  if (seconds < ALERT_FROM || seconds >= untilSeconds(until)) return false;
  return lastAlertAt === undefined || now - lastAlertAt >= ALERT_GAP_S;
}
