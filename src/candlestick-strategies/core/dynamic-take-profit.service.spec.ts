import type { PriceBar } from '../../strategies/strategy.types';
import { DynamicTakeProfitService } from './dynamic-take-profit.service';
import { PipCalculationService } from './pip-calculation.service';
import { RiskRewardCalculationService } from './risk-reward.service';
import { SwingDetectionService } from './swing-detection.service';

const pip = new PipCalculationService();
const tp = new DynamicTakeProfitService(pip, new RiskRewardCalculationService(pip), new SwingDetectionService());
const config = { swingLeftBars: 2, swingRightBars: 2, minimumRiskReward: 0.5 };

/** Flat candles with one swing low at index 3. */
function barsWithSwingLow(low: number): PriceBar[] {
  return [1.1810, 1.1805, 1.1800, low, 1.1801, 1.1806, 1.1811].map((l, i) => ({
    time: 1_700_000_000 + i * 3600, open: l + 0.0010, high: l + 0.0020, low: l, close: l + 0.0005,
  }));
}

describe('DynamicTakeProfitService', () => {
  it('a swing that rounds onto the entry is no target: RR 1:2 is used (EURUSD sells had TP = entry)', () => {
    const entry = 1.17897;
    const out = tp.selectFinalTp({
      symbol: 'EURUSD', side: 'SELL', entry, stopLoss: 1.18278, bars: barsWithSwingLow(1.178969999), pivotIndex: 6, config,
    });
    expect(out.finalTakeProfit).not.toBe(entry);
    expect(out.selectedTpType).toBe('RR_1_2');
    expect(out.finalTakeProfit).toBeCloseTo(entry - 2 * (1.18278 - entry), 5);
  });

  it('a real swing below the entry is still the target when it is nearer than 1:2', () => {
    const out = tp.selectFinalTp({
      symbol: 'EURUSD', side: 'SELL', entry: 1.17897, stopLoss: 1.18278, bars: barsWithSwingLow(1.1770), pivotIndex: 6, config,
    });
    expect(out).toMatchObject({ finalTakeProfit: 1.177, selectedTpType: 'PREVIOUS_SWING_LOW' });
  });

  it('no reward at all is rejected, not passed through', () => {
    // Stop on the wrong side: no risk, so no risk-reward. Before, this signal was kept.
    const out = tp.selectFinalTp({
      symbol: 'EURUSD', side: 'SELL', entry: 1.17897, stopLoss: 1.1780, bars: barsWithSwingLow(1.1770), pivotIndex: 6, config,
    });
    expect(out).toMatchObject({ finalTakeProfit: null, selectedTpType: 'NONE' });
  });
});
