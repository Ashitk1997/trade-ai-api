/**
 * Logical process roles. One PM2 process can carry several roles; `all` (the default)
 * keeps today's single-process behaviour where every background loop runs in the API.
 */
export const PROCESS_ROLES = [
  'api',
  'telegram',
  'signal-worker',
  'execution-worker',
  'position-worker',
  'terminal-manager',
  'billing-worker',
  'backtest-worker',
] as const;

export type ProcessRole = (typeof PROCESS_ROLES)[number];

const KNOWN = new Set<string>(PROCESS_ROLES);

export type ProcessRoleSet = {
  all: boolean;
  roles: ReadonlySet<ProcessRole>;
  unknown: string[];
};

/** Parse `PROCESS_ROLES` (comma/space separated). Empty or `all` means every role. */
export function parseProcessRoles(raw: string | undefined | null): ProcessRoleSet {
  const pieces = (raw ?? '')
    .split(/[\s,;]+/)
    .map((piece) => piece.trim().toLowerCase())
    .filter(Boolean);
  if (pieces.length === 0 || pieces.includes('all')) {
    return { all: true, roles: new Set(PROCESS_ROLES), unknown: [] };
  }
  const roles = new Set<ProcessRole>();
  const unknown: string[] = [];
  for (const piece of pieces) {
    if (KNOWN.has(piece)) roles.add(piece as ProcessRole);
    else unknown.push(piece);
  }
  return { all: false, roles, unknown };
}

export function hasProcessRole(set: ProcessRoleSet, role: ProcessRole): boolean {
  return set.all || set.roles.has(role);
}

/**
 * Role check for code that is not wired through DI (schedulers, monitors). Reads PROCESS_ROLES at call
 * time; call it from onModuleInit, after ConfigModule has loaded .env. Unset → every role (today's behaviour).
 */
export function processHasRole(role: ProcessRole): boolean {
  return hasProcessRole(parseProcessRoles(process.env.PROCESS_ROLES), role);
}
