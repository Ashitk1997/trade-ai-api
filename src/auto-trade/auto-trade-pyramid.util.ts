import { roundPrice } from './auto-trade-risk.util';

export const PYRAMID_MAX_LAYERS = 10;
export const PYRAMID_DEFAULT_LAYERS = PYRAMID_MAX_LAYERS;
/** Default only when session has no pyramidStepPoints saved. */
export const PYRAMID_STEP_POINTS = 3;
export const PYRAMID_LAYER_STOP_POINTS = 3;

export function resolvePyramidMaxLayers(value?: number): number {
  if (!Number.isFinite(value)) return PYRAMID_DEFAULT_LAYERS;
  return Math.max(1, Math.min(PYRAMID_MAX_LAYERS, Math.floor(value!)));
}

export function resolvePyramidStepPoints(value?: number): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return Math.min(500, value);
  }
  return PYRAMID_STEP_POINTS;
}
export type PyramidSetup = {
  side: 'BUY' | 'SELL';
  lastLayerEntryPrice: number;
  layerCount: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  primaryTicket?: number;
};

export function pyramidLayerStopLoss(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  points = PYRAMID_LAYER_STOP_POINTS,
): number {
  return side === 'BUY'
    ? roundPrice(symbol, entry - points)
    : roundPrice(symbol, entry + points);
}

const STEP_EPS = 1e-6;

export function pyramidFavorableStepReached(
  side: 'BUY' | 'SELL',
  lastLayerEntryPrice: number,
  ask: number,
  bid: number,
  stepPoints = PYRAMID_STEP_POINTS,
): boolean {
  const target = side === 'BUY'
    ? lastLayerEntryPrice + stepPoints
    : lastLayerEntryPrice - stepPoints;
  const mark = side === 'BUY' ? ask : bid;
  return side === 'BUY'
    ? mark >= target - STEP_EPS
    : mark <= target + STEP_EPS;
}

export function pyramidVolumeForLayer(
  layerIndex: number,
  configuredVolume: number,
  minimumVolume: number,
  volumeStep: number,
): number | undefined {
  if (
    !Number.isInteger(layerIndex)
    || layerIndex < 0
    || layerIndex >= PYRAMID_MAX_LAYERS
    || !Number.isFinite(configuredVolume)
    || configuredVolume <= 0
    || !Number.isFinite(minimumVolume)
    || minimumVolume <= 0
    || !Number.isFinite(volumeStep)
    || volumeStep <= 0
  ) {
    return undefined;
  }

  const precision = Math.min(8, Math.max(
    decimalPlaces(configuredVolume),
    decimalPlaces(minimumVolume),
    decimalPlaces(volumeStep),
  ));
  const candidate = Math.max(minimumVolume, configuredVolume - layerIndex * volumeStep);
  const stepsAboveMinimum = Math.floor((candidate - minimumVolume) / volumeStep + 1e-8);
  const volume = minimumVolume + stepsAboveMinimum * volumeStep;
  return Number(volume.toFixed(precision));
}

function decimalPlaces(value: number): number {
  const text = value.toString().toLowerCase();
  if (text.includes('e-')) return Number(text.split('e-')[1]) || 0;
  return text.split('.')[1]?.length ?? 0;
}

export function createPyramidSetup(input: {
  side: 'BUY' | 'SELL';
  fillPrice: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  primaryTicket?: number;
}): PyramidSetup {
  return {
    side: input.side,
    lastLayerEntryPrice: input.fillPrice,
    layerCount: 1,
    takeProfit1: input.takeProfit1,
    takeProfit2: input.takeProfit2,
    takeProfit3: input.takeProfit3,
    primaryTicket: input.primaryTicket,
  };
}

export function recoverPyramidSetup(
  managed: Array<{ side: 'BUY' | 'SELL'; priceOpen: number }>,
  plan?: { takeProfit1: number; takeProfit2: number; takeProfit3?: number; side: 'BUY' | 'SELL' },
): PyramidSetup | undefined {
  if (managed.length === 0 || !plan) return undefined;
  const side = plan.side;
  const legs = managed.filter((row) => row.side === side);
  if (legs.length === 0) return undefined;
  const lastLayerEntryPrice = side === 'BUY'
    ? Math.max(...legs.map((row) => row.priceOpen))
    : Math.min(...legs.map((row) => row.priceOpen));
  return {
    side,
    lastLayerEntryPrice,
    layerCount: Math.min(legs.length, PYRAMID_MAX_LAYERS),
    takeProfit1: plan.takeProfit1,
    takeProfit2: plan.takeProfit2,
    takeProfit3: plan.takeProfit3 ?? plan.takeProfit2,
  };
}
