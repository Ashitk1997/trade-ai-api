import { computeFusionScalpLevels, fusionEntryTolerancePrice, fusionRiskPips } from './fusion-levels.util';

describe('computeFusionScalpLevels', () => {
  it('snaps XAUUSD levels to pip grid with buffer on 15m', () => {
    const lv = computeFusionScalpLevels('XAUUSD', '15m', 'BUY', 2650.37, 2.4);
    expect(lv.entry).toBe(2650.37);
    expect(fusionRiskPips('XAUUSD', lv.entry, lv.sl)).toBeGreaterThanOrEqual(18);
    expect(lv.tp1 - lv.entry).toBeCloseTo(lv.entry - lv.sl, 5);
    expect(lv.tp2 - lv.entry).toBeCloseTo(2 * (lv.entry - lv.sl), 5);
  });

  it('converts MT5 tolerance pips to price distance on gold', () => {
    expect(fusionEntryTolerancePrice('XAUUSD', 3)).toBeCloseTo(0.3, 5);
  });
});