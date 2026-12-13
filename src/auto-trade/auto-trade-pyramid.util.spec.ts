import {
  createPyramidSetup,
  pyramidFavorableStepReached,
  pyramidLayerStopLoss,
  PYRAMID_MAX_LAYERS,
  pyramidVolumeForLayer,
  resolvePyramidMaxLayers,
  resolvePyramidStepPoints,
} from './auto-trade-pyramid.util';

describe('auto-trade-pyramid.util', () => {
  it('resolves a valid configurable layer cap and clamps invalid values', () => {
    expect(resolvePyramidMaxLayers()).toBe(10);
    expect(resolvePyramidMaxLayers(1)).toBe(1);
    expect(resolvePyramidMaxLayers(6)).toBe(6);
    expect(resolvePyramidMaxLayers(12)).toBe(10);
    expect(resolvePyramidMaxLayers(0)).toBe(1);
    expect(resolvePyramidMaxLayers(4.8)).toBe(4);
  });

  it('uses the configured UI volume for each of ten pyramid layers', () => {
    expect(PYRAMID_MAX_LAYERS).toBe(10);
    expect(Array.from({ length: PYRAMID_MAX_LAYERS }, (_, layer) => pyramidVolumeForLayer(layer, 0.05, 0.01, 0.01)))
      .toEqual([0.05, 0.04, 0.03, 0.02, 0.01, 0.01, 0.01, 0.01, 0.01, 0.01]);
    expect(Array.from({ length: 4 }, (_, layer) => pyramidVolumeForLayer(layer, 0.02, 0.01, 0.01)))
      .toEqual([0.02, 0.01, 0.01, 0.01]);
    expect(pyramidVolumeForLayer(10, 0.05, 0.01, 0.01)).toBeUndefined();
    expect(pyramidVolumeForLayer(0, 0, 0.01, 0.01)).toBeUndefined();
    expect(pyramidVolumeForLayer(0, 0.05, 0.01, 0)).toBeUndefined();
  });

  it('builds 3-point stop for add-on layers', () => {
    expect(pyramidLayerStopLoss('XAUUSD', 'BUY', 4103)).toBe(4100);
    expect(pyramidLayerStopLoss('XAUUSD', 'SELL', 4103)).toBe(4106);
  });

  it('detects +3 favorable move from last layer', () => {
    expect(pyramidFavorableStepReached('BUY', 4100, 4102.99, 4102.5)).toBe(false);
    expect(pyramidFavorableStepReached('BUY', 4100, 4103, 4102.5)).toBe(true);
    expect(pyramidFavorableStepReached('SELL', 4100, 4100.5, 4097)).toBe(true);
    expect(pyramidFavorableStepReached('SELL', 4100, 4100.5, 4097.01)).toBe(false);
  });

  it('resolves custom pyramid step from session', () => {
    expect(resolvePyramidStepPoints(5)).toBe(5);
    expect(resolvePyramidStepPoints(0)).toBe(3);
    expect(resolvePyramidStepPoints()).toBe(3);
    expect(pyramidFavorableStepReached('BUY', 4100, 4104.99, 4104.5, 5)).toBe(false);
    expect(pyramidFavorableStepReached('BUY', 4100, 4105, 4104.5, 5)).toBe(true);
  });

  it('starts pyramid setup at layer 1', () => {
    const row = createPyramidSetup({
      side: 'BUY',
      fillPrice: 4100,
      takeProfit1: 4110,
      takeProfit2: 4120,
      takeProfit3: 4130,
      primaryTicket: 1,
    });
    expect(row.layerCount).toBe(1);
    expect(row.lastLayerEntryPrice).toBe(4100);
  });
});
