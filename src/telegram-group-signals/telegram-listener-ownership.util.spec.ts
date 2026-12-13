import { DEFAULT_LISTENER_OWNER_CAP, listenerOwnerCap } from './telegram-listener-ownership.util';

describe('listenerOwnerCap', () => {
  it('keeps the old default of 50 when unset or invalid', () => {
    expect(DEFAULT_LISTENER_OWNER_CAP).toBe(50);
    for (const raw of [undefined, null, '', 'abc', '0', '-3']) expect(listenerOwnerCap(raw)).toBe(50);
  });
  it('accepts a positive integer and caps it at 5000', () => {
    expect(listenerOwnerCap('200')).toBe(200);
    expect(listenerOwnerCap(' 75.9 ')).toBe(75);
    expect(listenerOwnerCap('99999')).toBe(5000);
  });
});
