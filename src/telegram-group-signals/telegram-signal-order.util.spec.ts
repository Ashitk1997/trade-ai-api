import { planMt5Order } from './telegram-signal-order.util';
import type { StandardizedTelegramSignal } from './telegram-group-signal.types';

function signal(
  direction: 'BUY' | 'SELL',
  entryPrice: number | null,
  entryType: 'FIXED' | 'MARKET' = 'FIXED',
): StandardizedTelegramSignal {
  return {
    symbol: 'XAUUSD',
    direction,
    entry:
      entryType === 'MARKET' || entryPrice == null
        ? { type: 'MARKET', price: null, low: null, high: null }
        : { type: 'FIXED', price: entryPrice, low: null, high: null },
    targets: [{ target: 1, price: direction === 'BUY' ? entryPrice! + 20 : entryPrice! - 20 }],
    stopLoss: direction === 'BUY' ? entryPrice! - 10 : entryPrice! + 10,
    source: {
      type: 'TELEGRAM',
      groupId: '1',
      groupName: 't',
      messageId: 1,
      senderId: '1',
      messageTimestamp: 1,
    },
    status: 'RECEIVED',
    rawMessage: '',
    ingestKind: 'live',
  };
}

describe('planMt5Order', () => {
  it('uses market when entry near ask', () => {
    const plan = planMt5Order({
      signal: signal('BUY', 3820),
      bid: 3818,
      ask: 3820.5,
      tolerancePoints: 3,
    });
    expect(plan.orderType).toBe('MARKET_BUY');
    expect(plan.pending).toBe(false);
  });

  it('uses sell limit when entry above bid', () => {
    const plan = planMt5Order({
      signal: signal('SELL', 3825),
      bid: 3820,
      ask: 3822,
      tolerancePoints: 2,
    });
    expect(plan.orderType).toBe('SELL_LIMIT');
    expect(plan.price).toBe(3825);
    expect(plan.pending).toBe(true);
  });
});