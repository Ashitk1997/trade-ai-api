import { Logger } from '@nestjs/common';

const logger = new Logger('UpstoxHttp');

export async function upstoxFetch(
  url: string,
  init: RequestInit,
  label: string,
  timeoutMs = 28_000,
): Promise<Response | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
      return res;
    } catch (error) {
      const cause = error instanceof Error && 'cause' in error ? String(error.cause) : '';
      logger.warn(
        `Upstox ${label} failed (attempt ${attempt}/2): ${error instanceof Error ? error.message : String(error)}${cause ? ` · ${cause}` : ''}`,
      );
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
  }
  return null;
}