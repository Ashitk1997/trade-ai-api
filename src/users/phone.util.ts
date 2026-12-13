/**
 * Mobile numbers are stored as +<country><number>. Indian numbers may be typed without +91:
 * "98765 43210", "098765-43210", "919876543210" and "+91 98765 43210" all become +919876543210.
 */
export const DEFAULT_COUNTRY_CODE = '91';

/** Returns the stored form, or null when the input is not a usable mobile number. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = String(raw).trim().replace(/[\s().-]/g, '');
  if (value.startsWith('00')) value = `+${value.slice(2)}`;
  if (value.startsWith('+')) {
    const digits = value.slice(1);
    if (!/^\d{8,15}$/.test(digits)) return null;
    if (digits.startsWith(DEFAULT_COUNTRY_CODE)) {
      return isIndianMobile(digits.slice(2)) ? `+${digits}` : null;
    }
    return `+${digits}`;
  }
  if (!/^\d+$/.test(value)) return null;
  if (value.length === 11 && value.startsWith('0')) value = value.slice(1);
  if (value.length === 12 && value.startsWith(DEFAULT_COUNTRY_CODE)) value = value.slice(2);
  return isIndianMobile(value) ? `+${DEFAULT_COUNTRY_CODE}${value}` : null;
}

function isIndianMobile(tenDigits: string): boolean {
  return /^[6-9]\d{9}$/.test(tenDigits);
}

/** Login field: an "@" means email, anything else is read as a mobile number. */
export function looksLikeEmail(identifier: string): boolean {
  return identifier.includes('@');
}
