export type UserRole = 'user' | 'admin' | 'super_admin';

export function isPlatformStaff(role: UserRole | string): boolean {
  return role === 'admin' || role === 'super_admin';
}

export function isSuperAdmin(role: UserRole | string): boolean {
  return role === 'super_admin';
}

export function parseSuperAdminEmails(raw: string | undefined): Set<string> {
  const set = new Set<string>();
  if (!raw?.trim()) return set;
  for (const piece of raw.split(/[,;]/)) {
    const email = piece.trim().toLowerCase();
    if (email) set.add(email);
  }
  return set;
}