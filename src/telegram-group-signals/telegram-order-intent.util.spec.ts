import {
  INTENT_GIVE_UP_AFTER_MS,
  INTENT_NOT_FOUND_AFTER_MS,
  buildIntentKey,
  decideIntentReconcile,
  isDuplicateKeyError,
} from './telegram-order-intent.util';

describe('telegram order intent logic', () => {
  it('builds one key per signal, leg, account and occurrence', () => {
    const base = { groupId: '-100', messageId: 7, leg: 'signal' as const, accountId: 'a1', occurrence: 1 };
    expect(buildIntentKey(base)).toBe('-100:7:signal:a1:1');
    expect(buildIntentKey({ ...base, leg: 'smart' })).not.toBe(buildIntentKey(base));
    expect(buildIntentKey({ ...base, occurrence: 2 })).not.toBe(buildIntentKey(base));
    expect(buildIntentKey({ ...base })).toBe(buildIntentKey(base));
  });

  it('records a found order at any age', () => {
    expect(decideIntentReconcile(0, { status: 'found', ticket: 9, pending: false }))
      .toEqual({ action: 'recovered', ticket: 9, pending: false });
  });

  it('keeps looking for a missing order for 10 minutes, then gives up as not found', () => {
    expect(decideIntentReconcile(INTENT_NOT_FOUND_AFTER_MS - 1, { status: 'not_found' })).toEqual({ action: 'wait' });
    expect(decideIntentReconcile(INTENT_NOT_FOUND_AFTER_MS, { status: 'not_found' })).toEqual({ action: 'not_found' });
  });

  it('retries an unreadable broker or an ambiguous match for 24 hours, then hands over', () => {
    expect(decideIntentReconcile(INTENT_GIVE_UP_AFTER_MS - 1, { status: 'unavailable' })).toEqual({ action: 'wait' });
    expect(decideIntentReconcile(INTENT_GIVE_UP_AFTER_MS - 1, { status: 'ambiguous' })).toEqual({ action: 'wait' });
    expect(decideIntentReconcile(INTENT_GIVE_UP_AFTER_MS, { status: 'unavailable', reason: 'not connected' }))
      .toEqual({ action: 'unresolved', reason: 'Broker could not be read: not connected' });
    expect(decideIntentReconcile(INTENT_GIVE_UP_AFTER_MS, { status: 'ambiguous' }))
      .toMatchObject({ action: 'unresolved' });
  });

  it('recognises a MongoDB duplicate key error only', () => {
    expect(isDuplicateKeyError({ code: 11000 })).toBe(true);
    expect(isDuplicateKeyError(new Error('x'))).toBe(false);
    expect(isDuplicateKeyError(null)).toBe(false);
  });
});
