import { decodeAvatar, isValidBirthDate, isValidTimeZone, normalizeTelegramUsername } from './profile.util';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

describe('profile util', () => {
  it('accepts real IANA zones only', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('Mars/Base')).toBe(false);
  });

  it('accepts real past birth dates between 1900 and today', () => {
    const now = new Date('2026-12-13T00:00:00Z');
    expect(isValidBirthDate('1990-02-28', now)).toBe(true);
    expect(isValidBirthDate('1990-02-30', now)).toBe(false);
    expect(isValidBirthDate('1899-12-31', now)).toBe(false);
    expect(isValidBirthDate('2027-01-01', now)).toBe(false);
  });

  it('strips the @ from Telegram usernames', () => {
    expect(normalizeTelegramUsername(' @trader_01 ')).toBe('trader_01');
  });

  it('decodes a real PNG and rejects a mislabelled or fake image', () => {
    expect(decodeAvatar(`data:image/png;base64,${PNG_1PX}`)?.mime).toBe('image/png');
    expect(decodeAvatar(`data:image/jpeg;base64,${PNG_1PX}`)).toBeNull();
    expect(decodeAvatar(`data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`)).toBeNull();
    expect(decodeAvatar('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
  });
});
