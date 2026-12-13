import { buildFallbackSymbolSpec, parseSymbolSpecification } from './symbol-spec';

describe('broker symbol specification parser', () => {
  it('reads tick size, tick value, contract size, and lot limits', () => {
    const spec = parseSymbolSpecification('XAUUSD', [{
      name: 'XAUUSD',
      point: 0.01,
      tradeTickSize: 0.01,
      tradeTickValue: 1,
      tradeContractSize: 100,
      volumeMin: 0.01,
      volumeMax: 50,
      volumeStep: 0.01,
      bid: 2649.8,
      ask: 2650,
      spread: 20,
      currencyProfit: 'USD',
    }]);

    expect(spec).toMatchObject({
      symbol: 'XAUUSD',
      tickSize: 0.01,
      tickValue: 1,
      contractSize: 100,
      volumeMin: 0.01,
      volumeStep: 0.01,
      profitCurrency: 'USD',
      bid: 2649.8,
      ask: 2650,
    });
  });

  it('returns nothing when the broker omits lot or tick fields', () => {
    expect(parseSymbolSpecification('EURUSD', { name: 'EURUSD', point: 0.00001 })).toBeUndefined();
  });

  it('fills XAU defaults when MetaRPC only returns point and contract', () => {
    const spec = parseSymbolSpecification('XAUUSD', {
      name: 'XAUUSD',
      point: 0.01,
      tradeContractSize: 100,
      bid: 4100,
      ask: 4100.3,
    });
    expect(spec?.volumeMin).toBe(0.01);
    expect(spec?.tickValue).toBe(1);
  });

  it('builds fallback from live tick when symbol params are missing', () => {
    const spec = buildFallbackSymbolSpec('XAUUSD', { bid: 4100, ask: 4100.28 });
    expect(spec?.contractSize).toBe(100);
    expect(spec?.ask).toBe(4100.28);
  });
});
