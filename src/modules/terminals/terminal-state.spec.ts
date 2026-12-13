import {
  decideOnObservation,
  isAuthFailure,
  shouldReconnect,
  TerminalPolicy,
  TerminalSnapshot,
} from './terminal-state';
import { parseMonthKey, segmentOverlapMs, sumUsageMs, utcMonthWindow } from './terminal-usage.util';

const policy: TerminalPolicy = { autoReconnect: true, maxReconnectAttempts: 3, maxTransientFailures: 2 };
const connected: TerminalSnapshot = {
  connectionStatus: 'connected',
  desiredState: 'connected',
  reconnectAttempts: 0,
  consecutiveCheckFailures: 0,
  accountEnabled: true,
};

describe('decideOnObservation', () => {
  it('healthy → connected, heartbeat, attempts reset', () => {
    const decision = decideOnObservation({ ...connected, reconnectAttempts: 2 }, { kind: 'healthy' }, policy);
    expect(decision).toMatchObject({
      connectionStatus: 'connected',
      heartbeat: true,
      resetAttempts: true,
      releaseTerminal: false,
      reconnect: false,
    });
  });

  it('transient check failure keeps the session and escalates to error only after the threshold', () => {
    const first = decideOnObservation(connected, { kind: 'check_failed', error: 'timeout' }, policy);
    expect(first).toMatchObject({ connectionStatus: 'connected', consecutiveCheckFailures: 1, releaseTerminal: false });
    const second = decideOnObservation(
      { ...connected, consecutiveCheckFailures: 1 },
      { kind: 'check_failed' },
      policy,
    );
    expect(second).toMatchObject({ connectionStatus: 'error', consecutiveCheckFailures: 2, releaseTerminal: false });
  });

  it('terminal not found → release and reconnect when policy allows', () => {
    const decision = decideOnObservation(connected, { kind: 'not_found' }, policy);
    expect(decision).toMatchObject({ connectionStatus: 'reconnecting', releaseTerminal: true, reconnect: true });
  });

  it('unhealthy with auto-reconnect off → release, disconnected, no reconnect', () => {
    const decision = decideOnObservation(connected, { kind: 'unhealthy' }, { ...policy, autoReconnect: false });
    expect(decision).toMatchObject({ connectionStatus: 'disconnected', releaseTerminal: true, reconnect: false });
  });

  it('disabled account never reconnects and is never released by the manager', () => {
    const decision = decideOnObservation({ ...connected, accountEnabled: false }, { kind: 'not_found' }, policy);
    expect(decision).toMatchObject({ connectionStatus: 'disabled', releaseTerminal: false, reconnect: false });
  });
});

describe('shouldReconnect', () => {
  const lost: TerminalSnapshot = { ...connected, connectionStatus: 'disconnected' };

  it('requires the customer to want the account online', () => {
    expect(shouldReconnect(lost, policy)).toBe(true);
    expect(shouldReconnect({ ...lost, desiredState: 'disconnected' }, policy)).toBe(false);
  });

  it('stops after the attempt budget and on authentication failures', () => {
    expect(shouldReconnect({ ...lost, reconnectAttempts: 3 }, policy)).toBe(false);
    expect(shouldReconnect({ ...lost, authFailure: true }, policy)).toBe(false);
  });

  it('is off when the policy disables auto-reconnect', () => {
    expect(shouldReconnect(lost, { ...policy, autoReconnect: false })).toBe(false);
  });
});

describe('isAuthFailure', () => {
  it('recognises login and server-name errors from the MRPC client', () => {
    expect(isAuthFailure('MetaRPC could not log in to the broker (invalid login).')).toBe(true);
    expect(isAuthFailure('Broker server name not found in MetaAPI')).toBe(true);
    expect(isAuthFailure('MetaRPC request failed or timed out.')).toBe(false);
    expect(isAuthFailure(undefined)).toBe(false);
  });
});

describe('terminal usage accounting', () => {
  const d = (iso: string) => new Date(iso);

  it('clips segments to the window and counts open segments only to lastSeenAt', () => {
    const from = d('2026-12-01T00:00:00Z');
    const to = d('2027-01-01T00:00:00Z');
    expect(segmentOverlapMs(
      { startedAt: d('2026-11-30T23:00:00Z'), lastSeenAt: d('2026-12-01T02:00:00Z'), endedAt: d('2026-12-01T02:00:00Z') },
      from,
      to,
    )).toBe(2 * 3_600_000);
    expect(segmentOverlapMs(
      { startedAt: d('2026-12-10T00:00:00Z'), lastSeenAt: d('2026-12-10T05:00:00Z') },
      from,
      to,
    )).toBe(5 * 3_600_000);
    expect(segmentOverlapMs(
      { startedAt: d('2026-10-01T00:00:00Z'), lastSeenAt: d('2026-10-02T00:00:00Z'), endedAt: d('2026-10-02T00:00:00Z') },
      from,
      to,
    )).toBe(0);
  });

  it('sums several segments', () => {
    const window = utcMonthWindow(2026, 12);
    const total = sumUsageMs([
      { startedAt: d('2026-12-01T00:00:00Z'), lastSeenAt: d('2026-12-01T01:00:00Z'), endedAt: d('2026-12-01T01:00:00Z') },
      { startedAt: d('2026-12-31T23:30:00Z'), lastSeenAt: d('2027-01-01T00:30:00Z') },
    ], window.from, window.to);
    expect(total).toBe(1.5 * 3_600_000);
  });

  it('parses month keys', () => {
    expect(parseMonthKey('2026-02')).toEqual({ year: 2026, month: 2, key: '2026-02' });
    expect(() => parseMonthKey('2026-13')).toThrow();
    expect(() => parseMonthKey('26-1')).toThrow();
    expect(parseMonthKey(undefined, d('2026-12-12T00:00:00Z')).key).toBe('2026-12');
  });
});
