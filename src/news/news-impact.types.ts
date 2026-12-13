export type GoldDirection = 'GOLD_BULLISH' | 'GOLD_BEARISH' | 'GOLD_NEUTRAL' | 'GOLD_MIXED';

export type ImpactBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export type ImpactStrengthLabel = 'LOW' | 'MEDIUM' | 'HIGH' | 'VERY_HIGH';

export type ComponentKey =
  | 'importance'
  | 'surprise'
  | 'historical'
  | 'dxy'
  | 'yield10y'
  | 'xauusd';

export type ImpactComponentScore = {
  key: ComponentKey;
  available: boolean;
  weight: number;
  score: number;
  bias: ImpactBias;
  note: string;
};

export const IMPACT_WEIGHTS: Record<ComponentKey, number> = {
  importance: 0.25,
  surprise: 0.25,
  historical: 0.15,
  dxy: 0.15,
  yield10y: 0.1,
  xauusd: 0.1,
};

export function impactStrengthLabel(
  score: number,
  thresholds: { lowMax: number; mediumMax: number; highMax: number } = { lowMax: 30, mediumMax: 60, highMax: 80 },
): ImpactStrengthLabel {
  if (score <= thresholds.lowMax) return 'LOW';
  if (score <= thresholds.mediumMax) return 'MEDIUM';
  if (score <= thresholds.highMax) return 'HIGH';
  return 'VERY_HIGH';
}