export type BrokerOrderRow = {
  ticket: number;
  symbol: string;
  side?: 'BUY' | 'SELL';
  volume?: number;
  comment?: string;
};

export type OrderRecoveryCriteria = {
  /** The idempotency key carried in the MT5 comment, e.g. "TG-1234". */
  comment: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  /** Tickets already attributed to this signal (e.g. an earlier Smart Order row). */
  excludeTickets?: number[];
};

/** Every row that matches the criteria (exact comment, symbol, side, volume), minus excluded tickets. */
export function findOrdersByComment(
  rows: BrokerOrderRow[],
  criteria: OrderRecoveryCriteria,
): BrokerOrderRow[] {
  const comment = criteria.comment.trim();
  if (!comment) return [];
  const exclude = new Set(criteria.excludeTickets ?? []);
  const symbol = criteria.symbol.trim().toUpperCase();
  return rows.filter((row) => {
    if (!(row.ticket > 0) || exclude.has(row.ticket)) return false;
    if (row.symbol.trim().toUpperCase() !== symbol) return false;
    if (row.side && row.side !== criteria.side) return false;
    if (row.volume !== undefined && Math.abs(row.volume - criteria.volume) > 1e-9) return false;
    // Exact comment only: a truncated prefix ("TG-1234") could be another signal's full comment.
    return (row.comment ?? '').trim() === comment;
  });
}

/**
 * After an unknown /OrderSend outcome: find the order the broker actually created, if any.
 * Matches on exact comment, symbol, side and volume. Returns undefined when nothing matches,
 * or when the match is ambiguous (the caller then reports the outcome as unknown).
 */
export function recoverOrderByComment(
  rows: BrokerOrderRow[],
  criteria: OrderRecoveryCriteria,
): BrokerOrderRow | undefined {
  const matches = findOrdersByComment(rows, criteria);
  return matches.length === 1 ? matches[0] : undefined;
}
