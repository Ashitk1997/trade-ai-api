import { applyGlobalMaxStopLoss, capStopLossPointsDistance, GLOBAL_MAX_STOP_LOSS_POINTS } from './stop-loss-cap.util';

describe('stop-loss-cap.util', () => {
  it('keeps stop when distance is below the global max', () => {
    expect(applyGlobalMaxStopLoss('XAUUSD', 'BUY', 2650, 2645)).toBe(2645);
  });

  it('caps stop at 10 points when distance exceeds the max', () => {
    expect(applyGlobalMaxStopLoss('XAUUSD', 'BUY', 2650, 2635)).toBeCloseTo(2640, 2);
    expect(applyGlobalMaxStopLoss('XAUUSD', 'SELL', 2650, 2665)).toBeCloseTo(2660, 2);
  });

  it('caps configured point SL at 10', () => {
    expect(capStopLossPointsDistance(20)).toBe(20);
    expect(applyGlobalMaxStopLoss('XAUUSD', 'BUY', 2650, 2630, 15)).toBeCloseTo(2635, 2);
    expect(capStopLossPointsDistance(6)).toBe(6);
  });
});
