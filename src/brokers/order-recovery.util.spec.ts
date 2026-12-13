import { findOrdersByComment, recoverOrderByComment } from './order-recovery.util';

const base = { comment: 'TG-1234', symbol: 'XAUUSD', side: 'BUY' as const, volume: 0.02 };

describe('recoverOrderByComment', () => {
  it('finds the single order carrying our idempotency comment', () => {
    const rows = [
      { ticket: 1, symbol: 'XAUUSD', side: 'BUY' as const, volume: 0.02, comment: 'TG-999' },
      { ticket: 2, symbol: 'XAUUSD', side: 'BUY' as const, volume: 0.02, comment: 'TG-1234' },
    ];
    expect(recoverOrderByComment(rows, base)?.ticket).toBe(2);
  });

  it('requires symbol, side and volume to agree', () => {
    const row = { ticket: 2, symbol: 'XAUUSD', side: 'BUY' as const, volume: 0.02, comment: 'TG-1234' };
    expect(recoverOrderByComment([{ ...row, symbol: 'EURUSD' }], base)).toBeUndefined();
    expect(recoverOrderByComment([{ ...row, side: 'SELL' }], base)).toBeUndefined();
    expect(recoverOrderByComment([{ ...row, volume: 0.01 }], base)).toBeUndefined();
  });

  it('does not accept a truncated or longer comment', () => {
    const row = { ticket: 2, symbol: 'XAUUSD', side: 'BUY' as const, volume: 0.02 };
    expect(recoverOrderByComment([{ ...row, comment: 'TG-123' }], base)).toBeUndefined();
    expect(recoverOrderByComment([{ ...row, comment: 'TG-12345' }], base)).toBeUndefined();
  });

  it('returns nothing when ambiguous, and skips tickets already attributed', () => {
    const row = { symbol: 'XAUUSD', side: 'BUY' as const, volume: 0.02, comment: 'TG-1234' };
    const rows = [{ ticket: 5, ...row }, { ticket: 6, ...row }];
    expect(recoverOrderByComment(rows, base)).toBeUndefined();
    expect(recoverOrderByComment(rows, { ...base, excludeTickets: [5] })?.ticket).toBe(6);
  });
});

describe('findOrdersByComment', () => {
  it('returns every match so callers can detect ambiguity across positions and pending orders', () => {
    const rows = [
      { ticket: 1, symbol: 'XAUUSD', side: 'BUY' as const, volume: 0.02, comment: 'TG-1234' },
      { ticket: 2, symbol: 'xauusd', side: 'BUY' as const, volume: 0.02, comment: 'TG-1234' },
      { ticket: 3, symbol: 'XAUUSD', side: 'SELL' as const, volume: 0.02, comment: 'TG-1234' },
    ];
    expect(findOrdersByComment(rows, base).map((r) => r.ticket)).toEqual([1, 2]);
    expect(findOrdersByComment(rows, { ...base, excludeTickets: [1] }).map((r) => r.ticket)).toEqual([2]);
    expect(findOrdersByComment(rows, { ...base, comment: '  ' })).toEqual([]);
  });
});
