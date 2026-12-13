import {
  AUTO_TRADE_ORDER_COMMENT,
  isAutoTradeOrderComment,
  isManualTradeOrderComment,
  MANUAL_TRADE_ORDER_COMMENT,
} from './auto-trade-order.constants';

describe('auto-trade-order.constants', () => {
  it('recognizes auto-trade MT5 comments', () => {
    expect(isAutoTradeOrderComment(AUTO_TRADE_ORDER_COMMENT)).toBe(true);
    expect(isAutoTradeOrderComment('prefix TradeAIPro-AUTO suffix')).toBe(true);
    expect(isAutoTradeOrderComment(MANUAL_TRADE_ORDER_COMMENT)).toBe(false);
    expect(isAutoTradeOrderComment(undefined)).toBe(false);
  });

  it('recognizes manual TradeAI order comments', () => {
    expect(isManualTradeOrderComment(MANUAL_TRADE_ORDER_COMMENT)).toBe(true);
    expect(isManualTradeOrderComment(AUTO_TRADE_ORDER_COMMENT)).toBe(false);
    expect(isManualTradeOrderComment(undefined)).toBe(false);
  });
});
