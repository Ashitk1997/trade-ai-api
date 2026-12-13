import {
  resolveTargetLadderLeg,
  targetLadderCloseVolume,
} from './telegram-target-ladder.util';
import { TG_PROFIT_PROTECT_DEFAULTS } from './telegram-profit-protect.util';
import type { TelegramSignalTradeExecution } from './schemas/telegram-ingested-signal.schema';

describe('telegram target ladder', () => {
  const settings = {
    ...TG_PROFIT_PROTECT_DEFAULTS,
    enabled: true,
    targetLadderEnabled: true,
    targetLadderTp1Pct: 25,
    targetLadderTp2Pct: 25,
  };
  const targets = [
    { target: 1, price: 110 },
    { target: 2, price: 120 },
  ];
  const exec: TelegramSignalTradeExecution = {
    accountId: {} as never,
    tradeTicket: 1,
    tradePending: false,
  };

  it('computes slice from initial size', () => {
    expect(targetLadderCloseVolume(0.1, 0.1, 25)).toBe(0.03);
    expect(targetLadderCloseVolume(0.1, 0.07, 25)).toBe(0.03);
  });

  it('2 targets: ladder only at TP1, not at final TP2', () => {
    expect(resolveTargetLadderLeg(exec, settings, targets, 'BUY', 111)?.targetNum).toBe(1);
    const afterTp1 = { ...exec, ladderTp1ClosedAt: new Date() };
    expect(resolveTargetLadderLeg(afterTp1, settings, targets, 'BUY', 121)).toBeNull();
  });

  it('3+ targets: TP1 then TP2 partial, not at final TP3', () => {
    const afterTp1 = { ...exec, ladderTp1ClosedAt: new Date() };
    const three = [...targets, { target: 3, price: 130 }];
    const leg = resolveTargetLadderLeg(afterTp1, settings, three, 'BUY', 121);
    expect(leg?.targetNum).toBe(2);
    const afterTp2 = { ...afterTp1, ladderTp2ClosedAt: new Date() };
    expect(resolveTargetLadderLeg(afterTp2, settings, three, 'BUY', 131)).toBeNull();
  });

  it('single target: no ladder legs', () => {
    expect(resolveTargetLadderLeg(exec, settings, [{ target: 1, price: 110 }], 'BUY', 111)).toBeNull();
  });

  it('is off unless selected', () => {
    expect(
      resolveTargetLadderLeg(exec, { ...settings, targetLadderEnabled: false }, targets, 'BUY', 111),
    ).toBeNull();
  });
});