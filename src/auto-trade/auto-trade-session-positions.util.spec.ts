import { MANUAL_TRADE_ORDER_COMMENT, AUTO_TRADE_ORDER_COMMENT } from './auto-trade-order.constants';
import {
  adoptManualSessionTickets,
  appendManagedTicket,
  isBotOpenedAutoTradePosition,
} from './auto-trade-session-positions.util';

describe('auto-trade-session-positions.util', () => {
  it('adopts new manual tickets without removing existing', () => {
    const rows = [
      { ticket: 10, comment: AUTO_TRADE_ORDER_COMMENT },
      { ticket: 11, comment: MANUAL_TRADE_ORDER_COMMENT },
      { ticket: 12, comment: MANUAL_TRADE_ORDER_COMMENT },
    ];
    const first = adoptManualSessionTickets([10], rows);
    expect(first.tickets.sort()).toEqual([10, 11, 12]);
    expect(first.adopted).toEqual([11, 12]);
    const second = adoptManualSessionTickets(first.tickets, rows);
    expect(second.adopted).toEqual([]);
    expect(second.tickets.sort()).toEqual([10, 11, 12]);
  });

  it('classifies bot vs manual legs', () => {
    expect(isBotOpenedAutoTradePosition({ comment: AUTO_TRADE_ORDER_COMMENT })).toBe(true);
    expect(isBotOpenedAutoTradePosition({ comment: MANUAL_TRADE_ORDER_COMMENT })).toBe(false);
  });

  it('appendManagedTicket dedupes', () => {
    expect(appendManagedTicket([1, 2], 2)).toEqual([1, 2]);
    expect(appendManagedTicket([1], 3)).toEqual([1, 3]);
  });
});