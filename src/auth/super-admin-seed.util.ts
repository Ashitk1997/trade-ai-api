/** Same rules as RegisterDto, so a seeded password could also have been registered. */
const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).+$/;
const EMAIL_RULE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SuperAdminSeedPlan =
  | { action: 'skip'; reason: 'not_configured' }
  | { action: 'invalid'; reason: string }
  | { action: 'seed'; email: string; password: string };

/**
 * Reads SUPER_ADMIN_SEED_EMAIL / SUPER_ADMIN_SEED_PASSWORD. Both empty → nothing to do.
 * The password is never part of a reason or log message.
 */
export function planSuperAdminSeed(rawEmail: string | undefined, rawPassword: string | undefined): SuperAdminSeedPlan {
  const email = (rawEmail ?? '').trim().toLowerCase();
  const password = rawPassword ?? '';
  if (!email && !password) return { action: 'skip', reason: 'not_configured' };
  if (!email || !password) {
    return { action: 'invalid', reason: 'set both SUPER_ADMIN_SEED_EMAIL and SUPER_ADMIN_SEED_PASSWORD' };
  }
  if (email.length > 254 || !EMAIL_RULE.test(email)) return { action: 'invalid', reason: 'SUPER_ADMIN_SEED_EMAIL is not a valid email' };
  if (password.length < 12 || password.length > 72 || !PASSWORD_RULE.test(password)) {
    return {
      action: 'invalid',
      reason: 'SUPER_ADMIN_SEED_PASSWORD must be 12–72 characters with upper, lower, numeric and special characters',
    };
  }
  return { action: 'seed', email, password };
}
