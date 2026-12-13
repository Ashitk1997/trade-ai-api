/**
 * Telegram auth.SendCode expects E.164-style numbers with a leading + and country code.
 */
export function normalizeTelegramPhoneNumber(raw: string): string {
  let s = raw.trim();
  if (!s) throw new Error('empty');

  s = s.replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;

  if (!s.startsWith('+')) {
    const digits = s.replace(/\D/g, '');
    // India mobile without country code: 9876543210
    if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
    // 919876543210
    if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
    if (digits.length >= 8 && digits.length <= 15) return `+${digits}`;
    throw new Error('invalid');
  }

  const digits = s.slice(1).replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) throw new Error('invalid');
  return `+${digits}`;
}