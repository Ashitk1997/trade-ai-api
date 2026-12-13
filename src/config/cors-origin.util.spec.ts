import { corsOriginAllowed, parseWebOriginList } from './cors-origin.util';

describe('cors-origin.util', () => {
  it('parses comma-separated origins', () => {
    expect(parseWebOriginList('http://a:3000, http://b:3000')).toEqual([
      'http://a:3000',
      'http://b:3000',
    ]);
  });

  it('allows missing origin (mobile native)', () => {
    expect(corsOriginAllowed(undefined, 'http://localhost:3000')).toBe(true);
  });

  it('matches listed browser origin', () => {
    expect(corsOriginAllowed('http://13.204.64.121:3000', 'http://13.204.64.121:3000')).toBe(true);
    expect(corsOriginAllowed('http://evil.com', 'http://13.204.64.121:3000')).toBe(false);
  });
});