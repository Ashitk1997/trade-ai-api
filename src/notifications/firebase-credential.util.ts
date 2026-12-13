import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

/** Resolve service-account file from cwd / release-api / dist parent folders. */
export function resolveFirebaseCredentialPath(configuredPath: string): string {
  const trimmed = configuredPath.trim();
  if (!trimmed) return '';
  if (isAbsolute(trimmed) && existsSync(trimmed)) return trimmed;

  const cwd = process.cwd();
  const candidates = [
    resolve(cwd, trimmed),
    resolve(cwd, '..', trimmed),
    resolve(cwd, '..', '..', trimmed),
  ];
  for (const file of candidates) {
    if (existsSync(file)) return file;
  }
  return resolve(cwd, trimmed);
}

export function readFirebaseCredentialJson(inline: string | undefined, filePath: string | undefined): string {
  const jsonInline = inline?.trim();
  if (jsonInline) return jsonInline;
  const pathConfigured = filePath?.trim();
  if (!pathConfigured) {
    throw new Error(
      'Set FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_SERVICE_ACCOUNT_PATH in API .env (PM2 env_file must point at it).',
    );
  }
  const resolved = resolveFirebaseCredentialPath(pathConfigured);
  if (!existsSync(resolved)) {
    throw new Error(
      `Firebase service account file not found: "${pathConfigured}" (resolved ${resolved}). ` +
        'Copy trade-ai-pro-firebase-service-account.json into release-api/ on EC2.',
    );
  }
  return readFileSync(resolved, 'utf8');
}