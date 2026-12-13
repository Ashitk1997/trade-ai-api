import {
  DEFAULT_SYMBOL_LIST,
  cleanOwnerList,
  matchListedSymbol,
  symbolBlockReason,
  userSymbolView,
} from './symbol-access.util';

const list = [
  { symbol: 'XAUUSD', enabled: true },
  { symbol: 'XAGUSD', enabled: false },
  { symbol: 'EURUSD', enabled: true },
  { symbol: 'US30', enabled: false },
];

describe('symbol access', () => {
  it('default list enables only XAUUSD', () => {
    expect(DEFAULT_SYMBOL_LIST.filter((row) => row.enabled).map((row) => row.symbol)).toEqual(['XAUUSD']);
    expect(DEFAULT_SYMBOL_LIST).toHaveLength(13);
  });

  it('matches broker suffixes, prefixes and aliases to the listed symbol', () => {
    expect(matchListedSymbol('XAUUSDm', list)?.symbol).toBe('XAUUSD');
    expect(matchListedSymbol('xauusd.r', list)?.symbol).toBe('XAUUSD');
    expect(matchListedSymbol('#XAUUSD', list)?.symbol).toBe('XAUUSD');
    expect(matchListedSymbol('GOLD', list)?.symbol).toBe('XAUUSD');
    expect(matchListedSymbol('SILVER#', list)?.symbol).toBe('XAGUSD');
    expect(matchListedSymbol('US30.cash', list)?.symbol).toBe('US30');
    expect(matchListedSymbol('GBPUSD', list)).toBeNull();
  });

  it('refuses owner-disabled and user-disabled symbols, allows unlisted ones', () => {
    expect(symbolBlockReason('XAGUSDm', list, [])).toMatch(/disabled by the platform owner/);
    expect(symbolBlockReason('EURUSD', list, ['eurusd'])).toMatch(/My symbols/);
    expect(symbolBlockReason('XAUUSD', list, [])).toBeNull();
    expect(symbolBlockReason('GBPUSD', list, [])).toBeNull();
  });

  it('user view: a symbol is on only when the owner enabled it and the user did not switch it off', () => {
    expect(userSymbolView(list, ['EURUSD'])).toEqual([
      { symbol: 'XAUUSD', ownerEnabled: true, enabled: true },
      { symbol: 'XAGUSD', ownerEnabled: false, enabled: false },
      { symbol: 'EURUSD', ownerEnabled: true, enabled: false },
      { symbol: 'US30', ownerEnabled: false, enabled: false },
    ]);
  });

  it('cleans the owner list and rejects duplicates and bad names', () => {
    expect(cleanOwnerList([{ symbol: ' xauusd ', enabled: true }])).toEqual([{ symbol: 'XAUUSD', enabled: true }]);
    expect(cleanOwnerList([{ symbol: 'XAUUSD', enabled: true }, { symbol: 'xau-usd', enabled: false }])).toMatch(/twice/);
    expect(cleanOwnerList([{ symbol: 'XAU USD', enabled: true }])).toMatch(/not a valid/);
  });
});
