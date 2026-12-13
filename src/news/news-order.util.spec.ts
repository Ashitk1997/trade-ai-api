import { AUTO_TRADE_ORDER_COMMENT, MANUAL_TRADE_ORDER_COMMENT } from '../auto-trade/auto-trade-order.constants';
import { isAutomatedOrderComment, isGoldSymbol } from './news-order.util';

describe('news-order.util', () => {
  it('detects gold symbols', () => {
    expect(isGoldSymbol('XAUUSD')).toBe(true);
    expect(isGoldSymbol('xauusd.m')).toBe(true);
    expect(isGoldSymbol('EURUSD')).toBe(false);
  });

  it('classifies automated order comments', () => {
    expect(isAutomatedOrderComment(AUTO_TRADE_ORDER_COMMENT)).toBe(true);
    expect(isAutomatedOrderComment('TG-12345')).toBe(true);
    expect(isAutomatedOrderComment(MANUAL_TRADE_ORDER_COMMENT)).toBe(false);
    expect(isAutomatedOrderComment(undefined)).toBe(false);
  });
});