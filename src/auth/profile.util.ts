/** Pure helpers for the user profile (kept separate so they are easy to test). */

export const PROFILE_FIELDS = ['fullName', 'phone', 'country', 'city', 'timezone', 'dateOfBirth', 'telegramUsername', 'language'] as const;

/** App language for help text (info tips). Missing = English. */
export const APP_LANGUAGES = ['en', 'mr', 'hi'] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** YYYY-MM-DD that is a real date between 1900-01-01 and today. */
export function isValidBirthDate(value: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return false;
  return d.getTime() >= Date.UTC(1900, 0, 1) && d.getTime() <= now.getTime();
}

export function normalizeTelegramUsername(value: string): string {
  return value.trim().replace(/^@/, '');
}

const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP',
};

/** Decode a photo data URL and check the bytes really are that image type. Null when it is not. */
export function decodeAvatar(dataUrl: string): { mime: string; bytes: Buffer } | null {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(dataUrl);
  if (!match) return null;
  const mime = match[1];
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0 || bytes.length > 300_000) return null;
  return MAGIC[mime]?.(bytes) ? { mime, bytes } : null;
}
