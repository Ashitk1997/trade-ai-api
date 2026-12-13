/** MT5 ENUM_ORDER_TYPE — MetaRPC often returns these as numbers in OpenedOrders. */
const MT5_ORDER_TYPE_LABEL: Record<number, string> = {
  0: 'BUY',
  1: 'SELL',
  2: 'BUY_LIMIT',
  3: 'SELL_LIMIT',
  4: 'BUY_STOP',
  5: 'SELL_STOP',
  6: 'BUY_STOP_LIMIT',
  7: 'SELL_STOP_LIMIT',
  8: 'CLOSE_BY',
};

export function resolveMt5OrderTypeRaw(typeRaw: unknown): string {
  if (typeRaw === undefined || typeRaw === null) return '';
  if (typeof typeRaw === 'number' && Number.isInteger(typeRaw)) {
    return MT5_ORDER_TYPE_LABEL[typeRaw] ?? String(typeRaw);
  }
  const text = String(typeRaw).trim();
  if (/^\d+$/.test(text)) {
    const code = Number(text);
    if (Number.isInteger(code)) return MT5_ORDER_TYPE_LABEL[code] ?? text;
  }
  return text;
}

/** Raw MetaRPC / MT5 order type (string or numeric enum) → pending vs open position. */
export function isPendingMt5Type(typeRaw: unknown): boolean {
  const resolved = resolveMt5OrderTypeRaw(typeRaw).toUpperCase();
  if (!resolved) return false;
  const core = resolved.replace(/^TMT5_ORDER_TYPE_/, '').replace(/^ORDER_TYPE_/, '');
  if (core === 'BUY' || core === 'SELL' || core === 'CLOSE_BY') return false;
  if (core.includes('LIMIT') || core.includes('STOP')) return true;
  const numeric = Number(resolved);
  return Number.isInteger(numeric) && numeric >= 2 && numeric <= 7;
}

export function executionSideFromType(typeRaw: unknown): 'BUY' | 'SELL' {
  const resolved = resolveMt5OrderTypeRaw(typeRaw).toUpperCase();
  if (!resolved) return 'BUY';
  if (resolved.includes('SELL')) return 'SELL';
  const numeric = Number(resolved);
  if (numeric === 1 || numeric === 3 || numeric === 5 || numeric === 7) return 'SELL';
  return 'BUY';
}

export function formatMt5OrderTypeLabel(typeRaw: unknown): string {
  const resolved = resolveMt5OrderTypeRaw(typeRaw);
  const core = resolved
    .toUpperCase()
    .replace(/^TMT5_ORDER_TYPE_/, '')
    .replace(/^ORDER_TYPE_/, '');
  return core.replaceAll('_', ' ');
}