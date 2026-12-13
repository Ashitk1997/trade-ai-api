/** Default number of customers whose Telegram sessions one process listens to (unchanged from before). */
export const DEFAULT_LISTENER_OWNER_CAP = 50;
const MAX_LISTENER_OWNER_CAP = 5_000;

/** TELEGRAM_LISTENER_MAX_OWNERS → a sane positive integer; anything invalid keeps the default. */
export function listenerOwnerCap(raw: string | undefined | null): number {
  const n = Number(String(raw ?? '').trim());
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LISTENER_OWNER_CAP;
  return Math.min(MAX_LISTENER_OWNER_CAP, Math.floor(n));
}
