export type TerminalConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'reconnecting'
  | 'error'
  | 'disabled';

export type TerminalDesiredState = 'connected' | 'disconnected';

/** Result of one health check against MRPC `/CheckConnect`. */
export type TerminalObservation =
  | { kind: 'healthy' }
  /** MRPC answered: terminal alive but not connected to the MT server, or not alive. */
  | { kind: 'unhealthy'; error?: string }
  /** MRPC says the terminal id no longer exists. */
  | { kind: 'not_found' }
  /** Network / timeout / 5xx: says nothing about the terminal itself. */
  | { kind: 'check_failed'; error?: string };

export type TerminalSnapshot = {
  connectionStatus: TerminalConnectionStatus;
  desiredState: TerminalDesiredState;
  reconnectAttempts: number;
  consecutiveCheckFailures: number;
  accountEnabled: boolean;
  /** Last connection error was an authentication problem (wrong password/server). */
  authFailure?: boolean;
};

export type TerminalPolicy = {
  autoReconnect: boolean;
  maxReconnectAttempts: number;
  /** Transient check failures tolerated before the status shows `error` (session is kept). */
  maxTransientFailures: number;
};

export type TerminalDecision = {
  connectionStatus: TerminalConnectionStatus;
  consecutiveCheckFailures: number;
  /** The terminal id is gone; release it (close the usage segment, mark the account disconnected). */
  releaseTerminal: boolean;
  /** Schedule a re-login attempt (subject to nextReconnectAt and the per-terminal lease). */
  reconnect: boolean;
  /** Reset reconnectAttempts to 0. */
  resetAttempts: boolean;
  heartbeat: boolean;
  error?: string;
};

/** Decide what a health observation means for a terminal that currently holds a terminal id. */
export function decideOnObservation(
  snapshot: TerminalSnapshot,
  observation: TerminalObservation,
  policy: TerminalPolicy,
): TerminalDecision {
  if (!snapshot.accountEnabled) {
    return {
      connectionStatus: 'disabled',
      consecutiveCheckFailures: 0,
      releaseTerminal: false,
      reconnect: false,
      resetAttempts: false,
      heartbeat: observation.kind === 'healthy',
    };
  }
  switch (observation.kind) {
    case 'healthy':
      return {
        connectionStatus: 'connected',
        consecutiveCheckFailures: 0,
        releaseTerminal: false,
        reconnect: false,
        resetAttempts: true,
        heartbeat: true,
      };
    case 'check_failed': {
      const failures = snapshot.consecutiveCheckFailures + 1;
      return {
        connectionStatus: failures >= policy.maxTransientFailures ? 'error' : snapshot.connectionStatus,
        consecutiveCheckFailures: failures,
        releaseTerminal: false,
        reconnect: false,
        resetAttempts: false,
        heartbeat: false,
        error: observation.error ?? 'Health check failed; session kept.',
      };
    }
    case 'unhealthy':
    case 'not_found': {
      const reconnect = shouldReconnect(snapshot, policy);
      return {
        connectionStatus: reconnect ? 'reconnecting' : 'disconnected',
        consecutiveCheckFailures: 0,
        releaseTerminal: true,
        reconnect,
        resetAttempts: false,
        heartbeat: false,
        error: observation.kind === 'not_found'
          ? 'Terminal no longer exists at MRPC.'
          : observation.error ?? 'Terminal is not connected to the broker server.',
      };
    }
    default:
      return assertNever(observation);
  }
}

/** For a terminal that holds no terminal id: should the manager try to log it in again? */
export function shouldReconnect(snapshot: TerminalSnapshot, policy: TerminalPolicy): boolean {
  return policy.autoReconnect
    && snapshot.accountEnabled
    && snapshot.desiredState === 'connected'
    && !snapshot.authFailure
    && snapshot.reconnectAttempts < policy.maxReconnectAttempts;
}

const AUTH_FAILURE_PATTERN = /invalid login|invalid account|CONNECT_EX_INVALID_LOGIN|BROKER_SERVER_NOT_FOUND|server name not found/i;

/** Errors that will not fix themselves by retrying: wrong password, wrong server. */
export function isAuthFailure(message: string | undefined): boolean {
  return Boolean(message && AUTH_FAILURE_PATTERN.test(message));
}

function assertNever(value: never): never {
  throw new Error(`Unhandled terminal observation: ${JSON.stringify(value)}`);
}
