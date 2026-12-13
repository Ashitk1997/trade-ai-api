import { parseEnvBool } from './parse-env-bool';

describe('parseEnvBool', () => {
  it('defaults empty values to false', () => {
    expect(parseEnvBool(undefined)).toBe(false);
    expect(parseEnvBool('')).toBe(false);
  });

  it('parses common truthy and falsey strings', () => {
    expect(parseEnvBool('true')).toBe(true);
    expect(parseEnvBool('1')).toBe(true);
    expect(parseEnvBool('false')).toBe(false);
    expect(parseEnvBool('0')).toBe(false);
  });
});
