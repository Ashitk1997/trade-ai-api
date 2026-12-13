import type { TelegramOrderIntentState } from './schemas/telegram-order-intent.schema';

/** States the background reconciler still works on. */
export const OPEN_INTENT_STATES: TelegramOrderIntentState[] = ['sending', 'unknown'];

export const INTENT_RECONCILE_MIN_AGE_MS = 2 * 60_000;
export const INTENT_NOT_FOUND_AFTER_MS = 10 * 60_000;
export const INTENT_GIVE_UP_AFTER_MS = 24 * 60 * 60_000;

/** One key per (signal, leg, account, occurrence): the unique index makes a second send impossible. */
export function buildIntentKey(input: {
  groupId: string;
  messageId: number;
  leg: 'signal' | 'smart';
  accountId: string;
  occurrence: number;
}): string {
  return `${input.groupId}:${input.messageId}:${input.leg}:${input.accountId}:${input.occurrence}`;
}

export type IntentLookup =
  | { status: 'found'; ticket: number; pending: boolean }
  | { status: 'not_found' | 'ambiguous' | 'unavailable'; reason?: string };

export type IntentReconcileDecision =
  | { action: 'wait' }
  | { action: 'recovered'; ticket: number; pending: boolean }
  | { action: 'not_found' }
  | { action: 'unresolved'; reason: string };

/**
 * What the reconciler does with an open intent after a broker lookup. It never sends anything.
 * - found: record the ticket.
 * - not found: keep looking for 10 minutes (the broker may be slow to show it), then give up as not_found.
 * - ambiguous / broker unreadable: keep trying for 24 hours, then hand over to a human.
 */
export function decideIntentReconcile(ageMs: number, lookup: IntentLookup): IntentReconcileDecision {
  if (lookup.status === 'found') return { action: 'recovered', ticket: lookup.ticket, pending: lookup.pending };
  if (lookup.status === 'not_found') {
    return ageMs >= INTENT_NOT_FOUND_AFTER_MS ? { action: 'not_found' } : { action: 'wait' };
  }
  if (ageMs >= INTENT_GIVE_UP_AFTER_MS) {
    return {
      action: 'unresolved',
      reason: lookup.status === 'ambiguous'
        ? 'More than one broker order matches this signal.'
        : `Broker could not be read: ${lookup.reason ?? 'unavailable'}`,
    };
  }
  return { action: 'wait' };
}

export function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;
}
