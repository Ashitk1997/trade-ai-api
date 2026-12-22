import { UnauthorizedException } from '@nestjs/common';

/** What a banned user sees, when the owner chose to show it. */
export const BLOCKED_MESSAGE = 'Your account is blocked. Contact support.';
/** Without the message the app reacts as to an ended session. */
const SESSION_ENDED = 'Invalid or expired access token.';
const CACHE_MS = 30_000;

export type AccountBlock = { showMessage: boolean };
type Lookup = (userId: string) => Promise<AccountBlock | null>;

let lookup: Lookup | null = null;
const cache = new Map<string, { at: number; block: AccountBlock | null }>();

/** Set by AuthService: reads whether a user is banned. Unset (tests, workers): nobody is checked. */
export function setAccountBlockLookup(fn: Lookup | null): void {
  lookup = fn;
  cache.clear();
}

/**
 * Whether the user is banned, read at most every 30 s per user, so a ban reaches signed-in apps within that time.
 * A failed read lets the request through (the login check still holds).
 */
export async function accountBlock(userId: string, now = Date.now()): Promise<AccountBlock | null> {
  if (!lookup) return null;
  const hit = cache.get(userId);
  if (hit && now - hit.at < CACHE_MS) return hit.block;
  let block: AccountBlock | null = null;
  try {
    block = await lookup(userId);
  } catch {
    return hit?.block ?? null;
  }
  if (cache.size > 10_000) cache.clear();
  cache.set(userId, { at: now, block });
  return block;
}

/** After a ban or unban, so this process sees it at once. */
export function forgetAccountBlock(userId: string): void {
  cache.delete(userId);
}

export function blockedError(block: AccountBlock): UnauthorizedException {
  return new UnauthorizedException(block.showMessage ? BLOCKED_MESSAGE : SESSION_ENDED);
}
