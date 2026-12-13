export interface BrokerTradeRecord {
  accountId?: string;
  magicNumber?: number;
  symbol: string;
  direction?: 'BUY' | 'SELL';
  ticket?: number;
  comment?: string;
  executionId?: string;
}

export interface ReconciliationAttempt {
  accountId: string;
  magicNumber: number;
  symbol: string;
  direction: 'BUY' | 'SELL';
  executionId: string;
}

export type ReconciliationOutcome = {
  state: 'reconciled' | 'rejected' | 'unknown';
  brokerOrderStatus: 'FILLED' | 'REJECTED' | 'UNKNOWN';
  reconciliationStatus: 'RECONCILED' | 'PENDING';
  ticket?: number;
};

const CONFIRMED_STATES = new Set(['filled', 'rejected', 'failed', 'reconciled']);

export function isConfirmedExecutionState(state: string): boolean {
  return CONFIRMED_STATES.has(state);
}

export function reconcileBrokerAttempt(input: {
  attempt: ReconciliationAttempt;
  openOrders?: BrokerTradeRecord[];
  history?: BrokerTradeRecord[];
  queriesCompleted: boolean;
}): ReconciliationOutcome {
  if (!input.queriesCompleted || input.attempt.magicNumber <= 0) {
    return { state: 'unknown', brokerOrderStatus: 'UNKNOWN', reconciliationStatus: 'PENDING' };
  }
  const match = [...(input.openOrders ?? []), ...(input.history ?? [])].find((record) => matchesAttempt(record, input.attempt));
  if (!match) {
    return { state: 'rejected', brokerOrderStatus: 'REJECTED', reconciliationStatus: 'RECONCILED' };
  }
  return {
    state: 'reconciled',
    brokerOrderStatus: 'FILLED',
    reconciliationStatus: 'RECONCILED',
    ticket: match.ticket,
  };
}

function matchesAttempt(record: BrokerTradeRecord, attempt: ReconciliationAttempt): boolean {
  if (record.accountId && record.accountId !== attempt.accountId) return false;
  if (record.magicNumber !== attempt.magicNumber) return false;
  if (record.symbol.trim().toUpperCase() !== attempt.symbol.trim().toUpperCase()) return false;
  if (record.direction && record.direction !== attempt.direction) return false;
  if (record.executionId && record.executionId !== attempt.executionId) return false;
  if (record.comment && record.comment.includes(attempt.executionId) === false && /exec-|signal-/i.test(record.comment)) {
    return false;
  }
  return true;
}
