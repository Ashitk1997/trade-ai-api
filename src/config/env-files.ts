import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** .env files read at start, by the API and by the separate workers. */
export function resolveEnvFiles(): string[] {
  const cwd = process.cwd();
  return [
    join(cwd, '.env'),
    join(cwd, '.env.local'),
    join(cwd, '..', '.env'),
    join(cwd, '..', '.env.local'),
    join(cwd, '..', '..', '.env'),
    join(cwd, '..', '..', '.env.local'),
  ].filter((file) => existsSync(file));
}
