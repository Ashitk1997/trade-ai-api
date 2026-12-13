/** Parses common truthy/falsey env strings; unknown values fall back to `defaultValue`. */
export function parseEnvBool(raw: unknown, defaultValue = false): boolean {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  const value = String(raw).trim().toLowerCase();
  if (value === '1' || value === 'true' || value === 'yes' || value === 'on') return true;
  if (value === '0' || value === 'false' || value === 'no' || value === 'off') return false;
  return defaultValue;
}
