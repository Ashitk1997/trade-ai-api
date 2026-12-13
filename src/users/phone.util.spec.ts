import { looksLikeEmail, normalizePhone } from './phone.util';

describe('normalizePhone', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['98765 43210', '+919876543210'],
    ['098765-43210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['0091 9876543210', '+919876543210'],
    ['(+91) 98765-43210', '+919876543210'],
    ['+44 7911 123456', '+447911123456'],
    ['+1 (415) 555-2671', '+14155552671'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(['', '12345', '1234567890', '+91 12345 67890', 'abc', '+12', '98765432101234567'])('rejects %s', (input) => {
    expect(normalizePhone(input)).toBeNull();
  });

  it('tells email from mobile number', () => {
    expect(looksLikeEmail('a@b.com')).toBe(true);
    expect(looksLikeEmail('9876543210')).toBe(false);
  });
});
