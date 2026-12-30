import {
  capitalGrowthAutoFlipEnabled,
  capitalGrowthCanAddEntry,
  capitalGrowthMaxOpen,
  mergeCapitalGrowthDefaultsForSave,
  resolveCapitalGrowthLot,
  resolveCapitalGrowthMoneyTarget,
  resolveCapitalGrowthOrderLot,
} from './capital-growth.util';

describe('capital-growth.util', () => {
  it('growth is off until the user turns it on, and then stays on', () => {
    const fresh = mergeCapitalGrowthDefaultsForSave({}, null);
    expect(fresh).toMatchObject({ enableCapitalGrowthMode: false, takeProfitMoney: 0 });
    expect(mergeCapitalGrowthDefaultsForSave({}, { enableCapitalGrowthMode: true }).enableCapitalGrowthMode).toBe(true);
    expect(mergeCapitalGrowthDefaultsForSave({ enableCapitalGrowthMode: false }, { enableCapitalGrowthMode: true }).enableCapitalGrowthMode).toBe(false);
  });

  it('scales lot with equity tiers', () => {
    expect(resolveCapitalGrowthLot(100)).toBe(0.01);
    expect(resolveCapitalGrowthLot(300)).toBe(0.02);
    expect(resolveCapitalGrowthLot(1000)).toBe(0.05);
  });

  it('uses fixed base lot for orders unless equity tiers enabled', () => {
    const session = {
      enableCapitalGrowthMode: true,
      capitalGrowthBaseLot: 0.01,
      capitalGrowthEquityLotTiers: false,
    };
    expect(resolveCapitalGrowthOrderLot(session, { balance: 5000 })).toBe(0.01);
    expect(resolveCapitalGrowthOrderLot({ ...session, capitalGrowthEquityLotTiers: true }, { balance: 5000 })).toBe(
      0.1,
    );
  });

  it('uses min USD profit floor when growth mode is on', () => {
    expect(
      resolveCapitalGrowthMoneyTarget({
        enableCapitalGrowthMode: true,
        capitalGrowthMinProfitUsd: 1,
        takeProfitMoney: 0,
      }),
    ).toBe(1);
  });

  it('limits concurrent entries by max open', () => {
    const session = { enableCapitalGrowthMode: true, capitalGrowthMaxOpen: 5 };
    expect(capitalGrowthMaxOpen(session)).toBe(5);
    expect(
      capitalGrowthCanAddEntry(session, 'BUY', [
        { side: 'BUY' },
        { side: 'BUY' },
        { side: 'BUY' },
        { side: 'BUY' },
        { side: 'BUY' },
      ]),
    ).toBe(false);
    expect(capitalGrowthCanAddEntry(session, 'BUY', [{ side: 'BUY' }])).toBe(true);
    expect(capitalGrowthCanAddEntry(session, 'BUY', [{ side: 'SELL' }])).toBe(true);
    expect(
      capitalGrowthCanAddEntry(session, 'BUY', [
        { side: 'BUY' },
        { side: 'SELL' },
        { side: 'BUY' },
        { side: 'SELL' },
        { side: 'BUY' },
      ]),
    ).toBe(false);
  });

  it('sets takeProfitMoney on save when growth enabled', () => {
    const merged = mergeCapitalGrowthDefaultsForSave({ enableCapitalGrowthMode: true }, null);
    expect(merged.enableCapitalGrowthMode).toBe(true);
    expect(merged.takeProfitMoney).toBe(1);
  });

  it('enables auto flip by default when growth mode is on', () => {
    expect(capitalGrowthAutoFlipEnabled({ enableCapitalGrowthMode: true })).toBe(true);
    expect(capitalGrowthAutoFlipEnabled({ enableCapitalGrowthMode: true, capitalGrowthAutoFlip: false })).toBe(false);
    expect(capitalGrowthAutoFlipEnabled({ enableCapitalGrowthMode: false })).toBe(false);
  });
});