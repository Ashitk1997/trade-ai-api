import { isAutoTradeOrderComment, isManualTradeOrderComment } from './auto-trade-order.constants';

/** Bot-opened legs (strategy / pyramid) — used for entry locks and auto-close rules. */
export function isBotOpenedAutoTradePosition(row: { comment?: string }): boolean {
  return isAutoTradeOrderComment(row.comment);
}

export function adoptManualSessionTickets(
  managedTickets: number[],
  symbolPositions: Array<{ ticket: number; comment?: string }>,
): { tickets: number[]; adopted: number[] } {
  const set = new Set(managedTickets);
  const adopted: number[] = [];
  for (const row of symbolPositions) {
    if (!isManualTradeOrderComment(row.comment)) continue;
    if (set.has(row.ticket)) continue;
    set.add(row.ticket);
    adopted.push(row.ticket);
  }
  return { tickets: [...set], adopted };
}

export function appendManagedTicket(managedTickets: number[], ticket: number | undefined): number[] {
  if (ticket === undefined || !Number.isFinite(ticket) || ticket <= 0) return managedTickets;
  const set = new Set(managedTickets);
  set.add(ticket);
  return [...set];
}