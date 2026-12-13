import { auditPayload, MAX_AUDIT_JSON, sanitizeForAudit, statusOfError } from './trading-audit.util';

describe('trading audit sanitising', () => {
  it('redacts credentials, Telegram login codes and phone numbers at any depth', () => {
    const out = sanitizeForAudit({
      password: 'p', phoneNumber: '+91999', code: '12345', apiKey: 'k', sessionString: 's',
      nested: { accessToken: 't', volume: 0.01 }, symbol: 'XAUUSD',
    }) as Record<string, unknown>;
    expect(out).toEqual({
      password: '[redacted]', phoneNumber: '[redacted]', code: '[redacted]', apiKey: '[redacted]',
      sessionString: '[redacted]', nested: { accessToken: '[redacted]', volume: 0.01 }, symbol: 'XAUUSD',
    });
    expect(JSON.stringify(out)).not.toMatch(/\+91999|12345/);
  });

  it('keeps trading fields such as tickets, volumes and levels', () => {
    expect(sanitizeForAudit({ ticket: 5, stopLoss: 3990, side: 'BUY', tickets: [1, 2] }))
      .toEqual({ ticket: 5, stopLoss: 3990, side: 'BUY', tickets: [1, 2] });
  });

  it('caps long strings, long arrays and deep nesting', () => {
    const long = sanitizeForAudit('x'.repeat(1000)) as string;
    expect(long.length).toBeLessThanOrEqual(301);
    const arr = sanitizeForAudit(Array.from({ length: 60 }, (_, i) => i)) as unknown[];
    expect(arr).toHaveLength(51);
    expect(sanitizeForAudit({ a: { b: { c: { d: { e: 1 } } } } })).toEqual({ a: { b: { c: { d: '[nested]' } } } });
  });

  it('replaces an oversized payload with its size and drops empty ones', () => {
    const big = { rows: Array.from({ length: 50 }, () => 'y'.repeat(200)) };
    expect(auditPayload(big)).toEqual({ truncated: true, bytes: expect.any(Number) });
    expect((auditPayload(big) as { bytes: number }).bytes).toBeGreaterThan(MAX_AUDIT_JSON);
    expect(auditPayload({})).toBeUndefined();
    expect(auditPayload(undefined)).toBeUndefined();
  });

  it('reads the HTTP status of Nest exceptions, else 500', () => {
    expect(statusOfError({ getStatus: () => 404 })).toBe(404);
    expect(statusOfError(new Error('x'))).toBe(500);
  });
});
