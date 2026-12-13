/** Keys whose values never reach the audit log (credentials, Telegram login codes, phone numbers). */
const SENSITIVE_KEY = /pass|secret|token|session|^code$|otp|phone|api[-_]?key|authorization|cipher|authtag|^iv$/i;
const MAX_DEPTH = 4;
const MAX_ARRAY = 50;
const MAX_STRING = 300;
export const MAX_AUDIT_JSON = 4_000;

/** Deep copy with sensitive keys redacted and sizes capped, so an audit row can be stored safely. */
export function sanitizeForAudit(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= MAX_DEPTH) return '[nested]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY).map((item) => sanitizeForAudit(item, depth + 1));
    if (value.length > MAX_ARRAY) items.push(`[+${value.length - MAX_ARRAY} more]`);
    return items;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : sanitizeForAudit(inner, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** Sanitised payload, or a size note when it would be too large to keep. */
export function auditPayload(value: unknown): unknown {
  const clean = sanitizeForAudit(value);
  if (clean === undefined) return undefined;
  const json = JSON.stringify(clean);
  if (json === undefined || json === '{}') return undefined;
  return json.length > MAX_AUDIT_JSON ? { truncated: true, bytes: json.length } : clean;
}

/** HTTP status for a thrown error (Nest HttpException or anything else → 500). */
export function statusOfError(error: unknown): number {
  const status = (error as { getStatus?: () => number })?.getStatus?.();
  return typeof status === 'number' ? status : 500;
}
