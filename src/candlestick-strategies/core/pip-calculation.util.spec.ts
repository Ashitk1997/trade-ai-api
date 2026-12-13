import { getPipSize, pipRuleKey, priceDisplayDigits } from './pip-calculation.util';

describe('pip rules for broker symbol names', () => {
  it('treats suffixed gold and GOLD like XAUUSD', () => {
    for (const s of ['XAUUSD', 'XAUUSDm', 'xauusd.r', 'GOLD', 'GOLD#']) {
      expect(pipRuleKey(s)).toBe('XAUUSD');
      expect(getPipSize(s)).toBe(0.1);
      expect(priceDisplayDigits(s)).toBe(2);
    }
  });

  it('keeps forex and JPY rules, with or without a suffix', () => {
    expect(getPipSize('EURUSDm')).toBe(0.0001);
    expect(priceDisplayDigits('EURUSD.r')).toBe(5);
    expect(getPipSize('USDJPYm')).toBe(0.01);
    expect(priceDisplayDigits('USDJPYm')).toBe(3);
    expect(getPipSize('BTCUSD.x')).toBe(1);
  });

  it('an explicit override still wins', () => {
    expect(getPipSize('XAUUSDm', undefined, 0.01)).toBe(0.01);
  });
});
