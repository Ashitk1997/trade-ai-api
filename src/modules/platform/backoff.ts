export type BackoffOptions = {
  /** Delay for the first retry (attempt = 1). */
  baseMs: number;
  /** Upper bound before jitter. */
  maxMs: number;
  /** 0..1 — portion of the delay that is randomised ("equal jitter" when 0.5). */
  jitterRatio?: number;
  /** Injected for tests; defaults to Math.random. */
  random?: () => number;
};

/**
 * Exponential backoff with bounded jitter.
 * attempt 1 → ~baseMs, attempt 2 → ~2×baseMs, … capped at maxMs.
 * The result is always within [delay × (1 − jitterRatio), delay].
 */
export function computeBackoffMs(attempt: number, options: BackoffOptions): number {
  const base = Math.max(1, options.baseMs);
  const max = Math.max(base, options.maxMs);
  const jitter = Math.min(1, Math.max(0, options.jitterRatio ?? 0.5));
  const random = options.random ?? Math.random;
  const exponent = Math.min(Math.max(0, Math.floor(attempt) - 1), 30);
  const delay = Math.min(max, base * 2 ** exponent);
  const r = Math.min(1, Math.max(0, random()));
  return Math.round(delay * (1 - jitter) + delay * jitter * r);
}
