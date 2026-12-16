/** NSE / BSE index options session. India has no daylight saving, so IST is a fixed +05:30. */
const IST_OFFSET = 19_800;
const at = (hour: number, minute: number) => (hour * 60 + minute) * 60;

export const SESSION_OPEN = at(9, 15);
/** No new entry from here on; open intraday positions are closed. */
export const SQUARE_OFF = at(15, 15);
export const SESSION_CLOSE = at(15, 30);

export interface IstClock {
  day: string;
  weekday: number;
  /** Seconds since IST midnight. */
  seconds: number;
  /** Epoch seconds of IST midnight. */
  midnight: number;
}

export function istClock(epochSeconds: number): IstClock {
  const shifted = Math.floor(epochSeconds) + IST_OFFSET;
  const seconds = ((shifted % 86_400) + 86_400) % 86_400;
  const date = new Date(shifted * 1000);
  return {
    day: date.toISOString().slice(0, 10),
    weekday: date.getUTCDay(),
    seconds,
    midnight: Math.floor(epochSeconds) - seconds,
  };
}

/** Exchange holidays are not listed here: on a holiday no fresh candle arrives, so no setup is made. */
export function isSessionOpen(now: number): boolean {
  const clock = istClock(now);
  if (clock.weekday === 0 || clock.weekday === 6) return false;
  return clock.seconds >= SESSION_OPEN && clock.seconds < SESSION_CLOSE;
}

export function isEntryAllowed(now: number): boolean {
  return isSessionOpen(now) && istClock(now).seconds < SQUARE_OFF;
}

/** Start time of the newest candle that has fully closed today, or null before the first close. */
export function lastClosedBarStart(now: number, timeframeMinutes: number): number | null {
  const clock = istClock(now);
  const size = timeframeMinutes * 60;
  const closed = Math.floor((Math.min(clock.seconds, SESSION_CLOSE) - SESSION_OPEN) / size);
  if (closed < 1) return null;
  return clock.midnight + SESSION_OPEN + (closed - 1) * size;
}
