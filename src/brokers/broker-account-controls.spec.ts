jest.mock('@nestjs/common', () => ({
  BadRequestException: class BadRequestException extends Error {},
}));

import { BadRequestException } from '@nestjs/common';
import {
  applyAccountTradingPatch,
  DEFAULT_ACCOUNT_TRADING_STATE,
} from './broker-account-controls';

describe('account trading controls', () => {
  it('starts every account in paper mode with live trading off', () => {
    expect(DEFAULT_ACCOUNT_TRADING_STATE).toEqual({
      enabled: true,
      tradingMode: 'PAPER_TRADING',
      liveTradingEnabled: false,
      tradingAllowed: false,
    });
  });

  it('allows trading on a paper account without enabling live execution', () => {
    const next = applyAccountTradingPatch(DEFAULT_ACCOUNT_TRADING_STATE, {
      tradingAllowed: true,
      enabled: true,
    });

    expect(next).toEqual({
      enabled: true,
      tradingMode: 'PAPER_TRADING',
      liveTradingEnabled: false,
      tradingAllowed: true,
    });
  });

  it('rejects live trading on a paper account in the same write that turns trading on', () => {
    expect(() => applyAccountTradingPatch(
      { ...DEFAULT_ACCOUNT_TRADING_STATE, enabled: false },
      { enabled: true, tradingAllowed: true, liveTradingEnabled: true },
    )).toThrow(BadRequestException);
  });

  it('rejects live trading unless this write sets trading mode to LIVE', () => {
    expect(() => applyAccountTradingPatch(DEFAULT_ACCOUNT_TRADING_STATE, {
      liveTradingEnabled: true,
    })).toThrow(/paper account/i);
  });

  it('stores an explicit live opt-in and clears it when the account returns to paper', () => {
    const live = applyAccountTradingPatch(DEFAULT_ACCOUNT_TRADING_STATE, {
      tradingMode: 'LIVE',
      liveTradingEnabled: true,
    });
    expect(live.liveTradingEnabled).toBe(true);
    expect(live.tradingMode).toBe('LIVE');

    const paper = applyAccountTradingPatch(live, { tradingMode: 'PAPER_TRADING' });
    expect(paper.tradingMode).toBe('PAPER_TRADING');
    expect(paper.liveTradingEnabled).toBe(false);
  });
});
