import { parseJwtAccessTokenTtlSeconds, validateEnvironment } from './env.validation';

const validEnvironment = {
  MONGODB_URI: 'mongodb://127.0.0.1:27017/tradeai_pro',
  JWT_SECRET: 'a-private-secret-value-that-is-at-least-32-characters',
};

describe('validateEnvironment', () => {
  it('applies safe local defaults and a one-day access token', () => {
    expect(validateEnvironment(validEnvironment)).toMatchObject({
      NODE_ENV: 'development',
      PORT: 4000,
      WEB_ORIGIN: 'http://localhost:3000',
      JWT_ACCESS_TOKEN_TTL_SECONDS: 86_400,
      THROTTLE_TTL_SECONDS: 60,
      THROTTLE_LIMIT: 30,
    });
  });

  it('parses duration strings for JWT expiry', () => {
    expect(parseJwtAccessTokenTtlSeconds('1d')).toBe(86_400);
    expect(parseJwtAccessTokenTtlSeconds('12h')).toBe(43_200);
    expect(parseJwtAccessTokenTtlSeconds('900')).toBe(900);
  });

  it('rejects a missing or placeholder JWT secret', () => {
    expect(() => validateEnvironment({ ...validEnvironment, JWT_SECRET: '' })).toThrow(/JWT_SECRET/);
    expect(() => validateEnvironment({
      ...validEnvironment,
      JWT_SECRET: 'replace-this-with-a-random-secret-at-least-32-characters',
    })).toThrow(/JWT_SECRET/);
  });

  it('rejects invalid MongoDB URIs and ports', () => {
    expect(() => validateEnvironment({ ...validEnvironment, MONGODB_URI: 'http://localhost' })).toThrow(/MONGODB_URI/);
    expect(() => validateEnvironment({ ...validEnvironment, PORT: '70000' })).toThrow(/PORT/);
  });

});