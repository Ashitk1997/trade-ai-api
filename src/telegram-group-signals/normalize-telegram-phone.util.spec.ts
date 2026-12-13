import { normalizeTelegramPhoneNumber } from './normalize-telegram-phone.util';

describe('normalizeTelegramPhoneNumber', () => {
  it('accepts +91 format', () => {
    expect(normalizeTelegramPhoneNumber('+91 98765 43210')).toBe('+919876543210');
  });

  it('adds +91 for 10-digit Indian mobile', () => {
    expect(normalizeTelegramPhoneNumber('9876543210')).toBe('+919876543210');
  });

  it('adds + for 91 prefix without plus', () => {
    expect(normalizeTelegramPhoneNumber('919876543210')).toBe('+919876543210');
  });
});