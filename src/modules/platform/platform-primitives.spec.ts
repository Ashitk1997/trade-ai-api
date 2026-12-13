import { computeBackoffMs } from './backoff';
import { hasProcessRole, parseProcessRoles } from './process-roles';

describe('parseProcessRoles', () => {
  it('defaults to all roles when unset or empty', () => {
    for (const raw of [undefined, null, '', '   ']) {
      const set = parseProcessRoles(raw);
      expect(set.all).toBe(true);
      expect(hasProcessRole(set, 'telegram')).toBe(true);
      expect(hasProcessRole(set, 'terminal-manager')).toBe(true);
    }
  });

  it('treats an explicit "all" as every role', () => {
    expect(parseProcessRoles('api, all').all).toBe(true);
  });

  it('limits a process to the listed roles and reports unknown entries', () => {
    const set = parseProcessRoles('API terminal-manager;bogus');
    expect(set.all).toBe(false);
    expect(hasProcessRole(set, 'api')).toBe(true);
    expect(hasProcessRole(set, 'terminal-manager')).toBe(true);
    expect(hasProcessRole(set, 'telegram')).toBe(false);
    expect(set.unknown).toEqual(['bogus']);
  });
});

describe('computeBackoffMs', () => {
  const base = { baseMs: 1_000, maxMs: 60_000 };

  it('grows exponentially without jitter', () => {
    const noJitter = { ...base, jitterRatio: 0 };
    expect(computeBackoffMs(1, noJitter)).toBe(1_000);
    expect(computeBackoffMs(2, noJitter)).toBe(2_000);
    expect(computeBackoffMs(4, noJitter)).toBe(8_000);
  });

  it('caps at maxMs', () => {
    expect(computeBackoffMs(50, { ...base, jitterRatio: 0 })).toBe(60_000);
  });

  it('keeps jittered delays inside [delay*(1-jitter), delay]', () => {
    const low = computeBackoffMs(3, { ...base, jitterRatio: 0.5, random: () => 0 });
    const high = computeBackoffMs(3, { ...base, jitterRatio: 0.5, random: () => 1 });
    expect(low).toBe(2_000);
    expect(high).toBe(4_000);
    for (let i = 0; i < 50; i += 1) {
      const value = computeBackoffMs(3, { ...base, jitterRatio: 0.5 });
      expect(value).toBeGreaterThanOrEqual(2_000);
      expect(value).toBeLessThanOrEqual(4_000);
    }
  });

  it('treats attempt <= 1 as the first retry', () => {
    expect(computeBackoffMs(0, { ...base, jitterRatio: 0 })).toBe(1_000);
    expect(computeBackoffMs(-3, { ...base, jitterRatio: 0 })).toBe(1_000);
  });
});
