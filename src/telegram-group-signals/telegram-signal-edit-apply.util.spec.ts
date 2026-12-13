import { editIsApplicable, planEditApplication } from './telegram-signal-edit-apply.util';

const levels = (stopLoss: number, tps: number[]) => ({
  symbol: 'XAUUSD',
  direction: 'BUY' as const,
  entry: { type: 'FIXED' as const, price: 4000, low: null, high: null },
  stopLoss,
  targets: tps.map((price, i) => ({ target: i + 1, price })),
});
const buyPos = { side: 'BUY' as const, stopLoss: 3990, takeProfit: 4030, bid: 4005, ask: 4005.2 };

describe('planEditApplication', () => {
  it('only stop-loss and target edits are applicable', () => {
    expect(editIsApplicable(['stopLoss'])).toBe(true);
    expect(editIsApplicable(['stopLoss', 'targets'])).toBe(true);
    expect(editIsApplicable(['entry', 'stopLoss'])).toBe(false);
    expect(editIsApplicable(['direction'])).toBe(false);
    expect(editIsApplicable([])).toBe(false);
  });

  it('applies a tighter BUY stop that is still below the market', () => {
    const plan = planEditApplication({
      changes: ['stopLoss'], original: levels(3990, [4030]), edited: levels(3995, [4030]), position: buyPos, smartOrder: false,
    });
    expect(plan).toEqual({ stopLoss: 3995, skipped: [] });
  });

  it('never widens a stop', () => {
    const plan = planEditApplication({
      changes: ['stopLoss'], original: levels(3990, [4030]), edited: levels(3980, [4030]), position: buyPos, smartOrder: false,
    });
    expect(plan.stopLoss).toBeUndefined();
    expect(plan.skipped[0]).toMatch(/widen/);
  });

  it('keeps a trailed stop that is already tighter than the edit', () => {
    const plan = planEditApplication({
      changes: ['stopLoss'], original: levels(3990, [4030]), edited: levels(3995, [4030]),
      position: { ...buyPos, stopLoss: 4000 }, smartOrder: false,
    });
    expect(plan.stopLoss).toBeUndefined();
  });

  it('does not set a stop the market has already passed', () => {
    const plan = planEditApplication({
      changes: ['stopLoss'], original: levels(3990, [4030]), edited: levels(4006, [4030]), position: buyPos, smartOrder: false,
    });
    expect(plan.stopLoss).toBeUndefined();
    expect(plan.skipped[0]).toMatch(/beyond/);
  });

  it('SELL: tighter means lower and above the ask', () => {
    const sell = { side: 'SELL' as const, stopLoss: 4010, takeProfit: 3970, bid: 3999.8, ask: 4000 };
    const orig = { ...levels(4010, [3970]), direction: 'SELL' as const };
    expect(planEditApplication({
      changes: ['stopLoss'], original: orig, edited: { ...orig, stopLoss: 4005 }, position: sell, smartOrder: false,
    }).stopLoss).toBe(4005);
    expect(planEditApplication({
      changes: ['stopLoss'], original: orig, edited: { ...orig, stopLoss: 4015 }, position: sell, smartOrder: false,
    }).stopLoss).toBeUndefined();
  });

  it('moves the TP only when the position still has the TP the signal set', () => {
    const changed = planEditApplication({
      changes: ['targets'], original: levels(3990, [4020, 4030]), edited: levels(3990, [4020, 4040]), position: buyPos, smartOrder: false,
    });
    expect(changed).toEqual({ takeProfit: 4040, skipped: [] });

    const managed = planEditApplication({
      changes: ['targets'], original: levels(3990, [4030]), edited: levels(3990, [4040]),
      position: { ...buyPos, takeProfit: 4025 }, smartOrder: false,
    });
    expect(managed.takeProfit).toBeUndefined();
    expect(managed.skipped[0]).toMatch(/changed after/);

    const trailing = planEditApplication({
      changes: ['targets'], original: levels(3990, [4030]), edited: levels(3990, [4040]),
      position: { ...buyPos, takeProfit: 0 }, smartOrder: false,
    });
    expect(trailing.takeProfit).toBeUndefined();
  });

  it('never touches Smart Order rows or entry/side edits', () => {
    expect(planEditApplication({
      changes: ['stopLoss'], original: levels(3990, [4030]), edited: levels(3995, [4030]), position: buyPos, smartOrder: true,
    }).stopLoss).toBeUndefined();
    expect(planEditApplication({
      changes: ['stopLoss', 'entry'], original: levels(3990, [4030]), edited: levels(3995, [4030]), position: buyPos, smartOrder: false,
    }).stopLoss).toBeUndefined();
  });
});
