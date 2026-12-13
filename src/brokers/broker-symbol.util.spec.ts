import { brokerSymbolMatches, normalizeBrokerSymbolConfig, resolveBrokerSymbol } from './broker-symbol.util';

describe('resolveBrokerSymbol', () => {
  it('is the identity without configuration (today’s behaviour)', () => {
    expect(resolveBrokerSymbol('XAUUSD', undefined)).toBe('XAUUSD');
    expect(resolveBrokerSymbol('XAUUSD', {})).toBe('XAUUSD');
    expect(resolveBrokerSymbol(' XAUUSD ', { symbolMap: {}, symbolSuffix: '' })).toBe('XAUUSD');
  });

  it('applies explicit mappings case-insensitively', () => {
    const config = { symbolMap: { xauusd: 'GOLD', US30: 'DJ30.cash' } };
    expect(resolveBrokerSymbol('XAUUSD', config)).toBe('GOLD');
    expect(resolveBrokerSymbol('us30', config)).toBe('DJ30.cash');
  });

  it('appends the suffix to unmapped symbols, and the map wins over the suffix', () => {
    const config = { symbolMap: { XAUUSD: 'GOLD' }, symbolSuffix: 'm' };
    expect(resolveBrokerSymbol('EURUSD', config)).toBe('EURUSDm');
    expect(resolveBrokerSymbol('XAUUSD', config)).toBe('GOLD');
  });

  it('is idempotent: broker names pass through unchanged', () => {
    const config = { symbolMap: { XAUUSD: 'GOLD' }, symbolSuffix: '.r' };
    expect(resolveBrokerSymbol('GOLD', config)).toBe('GOLD');
    expect(resolveBrokerSymbol('EURUSD.r', config)).toBe('EURUSD.r');
    expect(resolveBrokerSymbol(resolveBrokerSymbol('EURUSD', config), config)).toBe('EURUSD.r');
  });
});

describe('brokerSymbolMatches', () => {
  it('matches the canonical or the mapped broker name', () => {
    const config = { symbolSuffix: 'm' };
    expect(brokerSymbolMatches('XAUUSDm', 'XAUUSD', config)).toBe(true);
    expect(brokerSymbolMatches('XAUUSD', 'XAUUSD', config)).toBe(true);
    expect(brokerSymbolMatches('EURUSDm', 'XAUUSD', config)).toBe(false);
  });
});

describe('normalizeBrokerSymbolConfig', () => {
  it('uppercases keys and trims values', () => {
    expect(normalizeBrokerSymbolConfig({ symbolMap: { ' xauusd ': ' GOLD ' }, symbolSuffix: ' m ' }))
      .toEqual({ symbolMap: { XAUUSD: 'GOLD' }, symbolSuffix: 'm' });
  });

  it('rejects unsafe names', () => {
    expect(() => normalizeBrokerSymbolConfig({ symbolMap: { XAUUSD: 'GO LD' } })).toThrow();
    expect(() => normalizeBrokerSymbolConfig({ symbolMap: { $where: 'x' } })).toThrow();
    expect(() => normalizeBrokerSymbolConfig({ symbolSuffix: 'toolongsuffix' })).toThrow();
  });

  it('caps the number of entries', () => {
    const big = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`S${i}`, `S${i}m`]));
    expect(() => normalizeBrokerSymbolConfig({ symbolMap: big })).toThrow();
  });
});
