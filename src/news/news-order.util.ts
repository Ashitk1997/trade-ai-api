import { isAutoTradeOrderComment } from '../auto-trade/auto-trade-order.constants';

const GOLD_SYMBOLS = new Set(['XAUUSD', 'GOLD']);

export function isGoldSymbol(symbol: string): boolean {
  const compact = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (GOLD_SYMBOLS.has(compact)) return true;
  const root = symbol.trim().toUpperCase().split(/[^A-Z0-9]/)[0] ?? '';
  return GOLD_SYMBOLS.has(root);
}

/** Automated pipeline orders subject to news filter (not default manual). */
export function isAutomatedOrderComment(comment: string | undefined): boolean {
  if (!comment?.trim()) return false;
  if (isAutoTradeOrderComment(comment)) return true;
  if (/^TG-/i.test(comment.trim())) return true;
  return false;
}