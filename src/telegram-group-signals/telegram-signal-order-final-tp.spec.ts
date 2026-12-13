import {
  resolveBrokerTakeProfit,
  resolveFinalSignalTargetPrice,
  signalHasOnlyTwoTargets,
} from './telegram-signal-order.util';
import type { StandardizedTelegramSignal } from './telegram-group-signal.types';

function sig(targets: Array<{ target: number; price: number }>): StandardizedTelegramSignal {
  return {
    symbol: 'XAUUSD',
    direction: 'BUY',
    entry: { type: 'FIXED', price: 3800, low: null, high: null },
    targets,
    stopLoss: 3790,
    source: { type: 'TELEGRAM', groupId: '1', groupName: 't', messageId: 1, senderId: '1', messageTimestamp: 1 },
    status: 'RECEIVED',
    rawMessage: '',
    ingestKind: 'live',
  };
}

describe('final signal TP', () => {
  it('uses TP2 when only two targets', () => {
    const s = sig([
      { target: 1, price: 3820 },
      { target: 2, price: 3840 },
    ]);
    expect(resolveFinalSignalTargetPrice(s)).toBe(3840);
    expect(resolveBrokerTakeProfit(s)).toBe(3840);
    expect(signalHasOnlyTwoTargets(s.targets)).toBe(true);
  });

  it('uses TP3 when present', () => {
    const s = sig([
      { target: 1, price: 3820 },
      { target: 2, price: 3840 },
      { target: 3, price: 3860 },
    ]);
    expect(resolveFinalSignalTargetPrice(s)).toBe(3860);
    expect(signalHasOnlyTwoTargets(s.targets)).toBe(false);
  });

  it('uses highest TP when four or more targets', () => {
    const s = sig([
      { target: 1, price: 3820 },
      { target: 2, price: 3840 },
      { target: 3, price: 3860 },
      { target: 4, price: 3880 },
    ]);
    expect(resolveBrokerTakeProfit(s)).toBe(3880);
  });

  it('uses sole TP1 when only one target', () => {
    const s = sig([{ target: 1, price: 3820 }]);
    expect(resolveBrokerTakeProfit(s)).toBe(3820);
  });
});