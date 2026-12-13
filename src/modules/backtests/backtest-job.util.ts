/** Largest report stored in full; MongoDB documents are capped at 16 MB. */
export const MAX_STORED_RESULT_BYTES = 12 * 1024 * 1024;
export const MAX_ACTIVE_JOBS_PER_CUSTOMER = 3;
export const STALE_RUNNING_MS = 15 * 60_000;
export const MAX_ATTEMPTS = 2;

/** Positive integer from env with a fallback. */
export function positiveInt(raw: string | undefined | null, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(String(raw ?? '').trim());
  return Number.isFinite(n) && n >= 1 ? Math.min(max, Math.floor(n)) : fallback;
}

/** Keep the full report if it fits; otherwise keep only the summary and say so. */
export function storableResult(report: { summary?: unknown } & Record<string, unknown>): {
  result?: unknown;
  summary?: unknown;
  truncated: boolean;
  bytes: number;
} {
  const bytes = Buffer.byteLength(JSON.stringify(report), 'utf8');
  if (bytes <= MAX_STORED_RESULT_BYTES) return { result: report, summary: report.summary, truncated: false, bytes };
  return { summary: report.summary, truncated: true, bytes };
}

/** A running job whose worker stopped sending heartbeats: run it again once, then give up. */
export function staleJobAction(attempts: number): 'requeue' | 'fail' {
  return attempts < MAX_ATTEMPTS ? 'requeue' : 'fail';
}

export function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
