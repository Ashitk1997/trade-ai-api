import { Logger } from '@nestjs/common';

const logger = new Logger('TelegramHttp');

export async function telegramFetch(
  url: string | URL,
  init: RequestInit,
  label: string,
  timeoutMs = 30_000,
): Promise<Response | null> {
  const href = typeof url === 'string' ? url : url.toString();
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(href, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
      return res;
    } catch (error) {
      const cause = error instanceof Error && 'cause' in error ? String(error.cause) : '';
      logger.warn(
        `Telegram ${label} failed (attempt ${attempt}/2): ${error instanceof Error ? error.message : String(error)}${cause ? ` · ${cause}` : ''}`,
      );
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }
  }
  return null;
}