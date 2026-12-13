/** MT5 order comment — used to tell auto-trade positions apart from manual broker orders. */
export const AUTO_TRADE_ORDER_COMMENT = 'TradeAIPro-AUTO';

export const MANUAL_TRADE_ORDER_COMMENT = 'TradeAIPro-Manual';

export const CANDLESTICK_AUTO_TRADE_COMMENT = 'TradeAIPro-CS';

export function isAutoTradeOrderComment(comment: string | undefined): boolean {
  if (!comment) return false;
  return comment.includes('TradeAIPro-AUTO');
}

export function isManualTradeOrderComment(comment: string | undefined): boolean {
  if (!comment) return false;
  return comment.includes(MANUAL_TRADE_ORDER_COMMENT);
}
