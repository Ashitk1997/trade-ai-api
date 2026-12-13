import type { FundamentalResult } from './news-fundamental-rules';
import {
  IMPACT_WEIGHTS,
  type ComponentKey,
  type GoldDirection,
  type ImpactBias,
  type ImpactComponentScore,
  type ImpactStrengthLabel,
  impactStrengthLabel,
} from './news-impact.types';

export type MarketConfirmInput = {
  dxyBias?: ImpactBias;
  dxyScore?: number;
  dxyNote?: string;
  yieldBias?: ImpactBias;
  yieldScore?: number;
  yieldNote?: string;
  xauBias?: ImpactBias;
  xauScore?: number;
  xauNote?: string;
};

export type HistoricalBiasInput = {
  available: boolean;
  bias?: ImpactBias;
  score?: number;
  note?: string;
};

export type AggregatedImpact = {
  goldDirection: GoldDirection;
  impactScore: number;
  impactStrength: ImpactStrengthLabel;
  componentScores: ImpactComponentScore[];
  dataCompleteness: number;
  fundamentalAnalysis: string;
  marketConfirmation: string;
  technicalConfirmation: string;
  confidenceLabel: string;
};

export function aggregateImpact(
  fundamental: FundamentalResult,
  historical: HistoricalBiasInput,
  market: MarketConfirmInput,
  opts?: {
    weights?: Record<ComponentKey, number>;
    strengthThresholds?: { lowMax: number; mediumMax: number; highMax: number };
  },
): AggregatedImpact {
  const weights = opts?.weights ?? IMPACT_WEIGHTS;
  const strengthThresholds = opts?.strengthThresholds ?? { lowMax: 30, mediumMax: 60, highMax: 80 };
  const components: ImpactComponentScore[] = [
    importanceComponent(fundamental, weights.importance),
    surpriseComponent(fundamental, weights.surprise),
    historicalComponent(historical, weights.historical),
    marketComponent('dxy', market.dxyBias, market.dxyScore, market.dxyNote, weights.dxy),
    marketComponent('yield10y', market.yieldBias, market.yieldScore, market.yieldNote, weights.yield10y),
    marketComponent('xauusd', market.xauBias, market.xauScore, market.xauNote, weights.xauusd),
  ];

  const available = components.filter((c) => c.available);
  const weightSum = available.reduce((s, c) => s + c.weight, 0) || 1;
  const dataCompleteness = Math.round((available.length / components.length) * 100);

  let bullish = 0;
  let bearish = 0;
  let strengthSum = 0;

  for (const c of available) {
    const w = c.weight / weightSum;
    strengthSum += c.score * w;
    if (c.bias === 'BULLISH') bullish += w * c.score;
    if (c.bias === 'BEARISH') bearish += w * c.score;
  }

  const impactScore = Math.round(Math.min(100, Math.max(0, strengthSum)));
  let goldDirection: GoldDirection = fundamental.goldDirection;

  const bullBearGap = Math.abs(bullish - bearish);
  if (bullBearGap < 8 && bullish > 0 && bearish > 0) {
    goldDirection = 'GOLD_MIXED';
  } else if (bullish > bearish + 5) {
    goldDirection = 'GOLD_BULLISH';
  } else if (bearish > bullish + 5) {
    goldDirection = 'GOLD_BEARISH';
  } else if (!fundamental.confirmedPostRelease) {
    goldDirection = fundamental.goldDirection;
  } else if (goldDirection === 'GOLD_NEUTRAL' && bullBearGap >= 8) {
    goldDirection = bullish > bearish ? 'GOLD_BULLISH' : 'GOLD_BEARISH';
  }

  const marketLines = [
    market.dxyNote,
    market.yieldNote,
    market.xauNote,
  ].filter(Boolean);
  const technicalConfirmation =
    market.xauNote ?? 'No XAUUSD closed-candle confirmation yet.';

  return {
    goldDirection,
    impactScore,
    impactStrength: impactStrengthLabel(impactScore, strengthThresholds),
    componentScores: components,
    dataCompleteness,
    fundamentalAnalysis: fundamental.explanation,
    marketConfirmation: marketLines.length ? marketLines.join(' · ') : 'Macro confirmation pending.',
    technicalConfirmation,
    confidenceLabel: confidenceFromCompleteness(dataCompleteness, fundamental.confirmedPostRelease),
  };
}

function confidenceFromCompleteness(completeness: number, confirmed: boolean): string {
  if (!confirmed) return completeness >= 50 ? 'PRE_RELEASE' : 'LOW_DATA';
  if (completeness >= 85) return 'HIGH';
  if (completeness >= 55) return 'MEDIUM';
  return 'LOW';
}

function importanceComponent(fundamental: FundamentalResult, weight: number): ImpactComponentScore {
  const score =
    fundamental.surpriseAvailable ? Math.min(100, fundamental.surpriseScore) : fundamental.surpriseScore;
  return {
    key: 'importance',
    available: true,
    weight,
    score,
    bias: fundamental.bias,
    note: 'Calendar importance and event tier.',
  };
}

function surpriseComponent(fundamental: FundamentalResult, weight: number): ImpactComponentScore {
  return {
    key: 'surprise',
    available: fundamental.surpriseAvailable,
    weight,
    score: fundamental.surpriseAvailable ? fundamental.surpriseScore : 0,
    bias: fundamental.bias,
    note: fundamental.surpriseAvailable ? 'Actual vs forecast surprise.' : 'Surprise unavailable until actual and forecast exist.',
  };
}

function historicalComponent(historical: HistoricalBiasInput, weight: number): ImpactComponentScore {
  return {
    key: 'historical',
    available: historical.available,
    weight,
    score: historical.score ?? 0,
    bias: historical.bias ?? 'NEUTRAL',
    note: historical.note ?? 'No historical reaction sample yet.',
  };
}

function marketComponent(
  key: 'dxy' | 'yield10y' | 'xauusd',
  bias: ImpactBias | undefined,
  score: number | undefined,
  note: string | undefined,
  weight: number,
): ImpactComponentScore {
  const available = Boolean(bias && score !== undefined && note);
  return {
    key,
    available,
    weight,
    score: score ?? 0,
    bias: bias ?? 'NEUTRAL',
    note: note ?? `${key} data unavailable.`,
  };
}