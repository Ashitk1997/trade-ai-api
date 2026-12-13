/** Comma-separated WEB_ORIGIN values; `*` allows any browser origin. */
export function parseWebOriginList(webOriginEnv?: string): string[] {
  const raw = (webOriginEnv ?? process.env.WEB_ORIGIN ?? 'http://localhost:3000').trim();
  if (raw === '*') return ['*'];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Native apps (React Native) and server-side clients often send no Origin header. */
export function corsOriginAllowed(origin: string | undefined, webOriginEnv?: string): boolean {
  if (!origin) return true;
  const allowed = parseWebOriginList(webOriginEnv);
  if (allowed.includes('*')) return true;
  return allowed.some((entry) => entry === origin);
}

export function expressCorsOriginDelegate(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
) {
  callback(null, corsOriginAllowed(origin));
}