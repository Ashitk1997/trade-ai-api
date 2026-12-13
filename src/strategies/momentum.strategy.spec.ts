import { evaluateMomentumSignal } from './momentum.strategy';

describe('evaluateMomentumSignal', () => {
  it('returns BUY when ask rises above the configured band', () => {
    expect(evaluateMomentumSignal({ referenceAsk: 2000, ask: 2001.1, movePercent: 0.05 })).toBe('BUY');
  });
});
