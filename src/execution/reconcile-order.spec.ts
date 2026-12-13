import { reconcileBrokerAttempt } from './reconcile-order';

const attempt = {
  accountId: 'account-1',
  magicNumber: 222000111,
  symbol: 'XAUUSD',
  direction: 'BUY' as const,
  executionId: 'exec-paper-001',
};

describe('broker reconciliation', () => {
  it('confirms a fill from history when the magic number and account match', () => {
    const outcome = reconcileBrokerAttempt({
      attempt,
      openOrders: [{ accountId: 'account-2', magicNumber: 222000111, symbol: 'XAUUSD', direction: 'BUY', ticket: 9 }],
      history: [{ accountId: 'account-1', magicNumber: 222000111, symbol: 'XAUUSD', direction: 'BUY', ticket: 44 }],
      queriesCompleted: true,
    });

    expect(outcome).toEqual({
      state: 'reconciled',
      brokerOrderStatus: 'FILLED',
      reconciliationStatus: 'RECONCILED',
      ticket: 44,
    });
  });

  it('does not treat another magic number as this attempt', () => {
    const outcome = reconcileBrokerAttempt({
      attempt,
      openOrders: [{ accountId: 'account-1', magicNumber: 111, symbol: 'XAUUSD', direction: 'BUY', ticket: 8 }],
      history: [],
      queriesCompleted: true,
    });

    expect(outcome.state).toBe('rejected');
    expect(outcome.reconciliationStatus).toBe('RECONCILED');
    expect(outcome.ticket).toBeUndefined();
  });

  it('stays unknown when the broker query did not finish', () => {
    const outcome = reconcileBrokerAttempt({
      attempt,
      openOrders: [],
      history: [],
      queriesCompleted: false,
    });

    expect(outcome).toEqual({
      state: 'unknown',
      brokerOrderStatus: 'UNKNOWN',
      reconciliationStatus: 'PENDING',
    });
  });
});
