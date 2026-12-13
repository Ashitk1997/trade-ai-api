import { executionSideFromType, formatMt5OrderTypeLabel, isPendingMt5Type } from './mt5-order-kind.util';

describe('mt5 order kind', () => {
  it('treats numeric limit/stop types as pending', () => {
    expect(isPendingMt5Type(2)).toBe(true);
    expect(isPendingMt5Type('3')).toBe(true);
    expect(isPendingMt5Type(0)).toBe(false);
    expect(isPendingMt5Type(1)).toBe(false);
  });

  it('labels and sides for numeric enums', () => {
    expect(formatMt5OrderTypeLabel(2)).toBe('BUY LIMIT');
    expect(executionSideFromType(3)).toBe('SELL');
    expect(executionSideFromType(2)).toBe('BUY');
  });
});