export const MT5_EXECUTION_TYPES = [
  'MARKET_BUY',
  'MARKET_SELL',
  'BUY_LIMIT',
  'SELL_LIMIT',
  'BUY_STOP',
  'SELL_STOP',
  'BUY_STOP_LIMIT',
  'SELL_STOP_LIMIT',
] as const;

export type Mt5ExecutionType = (typeof MT5_EXECUTION_TYPES)[number];

export const MT5_METARPC_OPERATION: Record<Mt5ExecutionType, string> = {
  MARKET_BUY: 'TMT5_ORDER_TYPE_BUY',
  MARKET_SELL: 'TMT5_ORDER_TYPE_SELL',
  BUY_LIMIT: 'TMT5_ORDER_TYPE_BUY_LIMIT',
  SELL_LIMIT: 'TMT5_ORDER_TYPE_SELL_LIMIT',
  BUY_STOP: 'TMT5_ORDER_TYPE_BUY_STOP',
  SELL_STOP: 'TMT5_ORDER_TYPE_SELL_STOP',
  BUY_STOP_LIMIT: 'TMT5_ORDER_TYPE_BUY_STOP_LIMIT',
  SELL_STOP_LIMIT: 'TMT5_ORDER_TYPE_SELL_STOP_LIMIT',
};

export function isMarketExecutionType(type: Mt5ExecutionType): boolean {
  return type === 'MARKET_BUY' || type === 'MARKET_SELL';
}

export function needsEntryPrice(type: Mt5ExecutionType): boolean {
  return !isMarketExecutionType(type);
}

export function needsStopLimitPrice(type: Mt5ExecutionType): boolean {
  return type === 'BUY_STOP_LIMIT' || type === 'SELL_STOP_LIMIT';
}

export function executionSideLabel(type: Mt5ExecutionType): 'BUY' | 'SELL' {
  return type.includes('SELL') ? 'SELL' : 'BUY';
}