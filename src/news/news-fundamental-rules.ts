import { classifyNewsEventType } from './news-event-patterns';
import type { GoldDirection, ImpactBias } from './news-impact.types';

export type FundamentalInput = {
  event: string;
  importance: 'HIGH' | 'MEDIUM' | 'LOW';
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  fomcTone?: 'HAWKISH' | 'DOVISH' | 'NEUTRAL';
  fomcToneNote?: string;
};

export type FundamentalResult = {
  bias: ImpactBias;
  goldDirection: GoldDirection;
  surpriseScore: number;
  explanation: string;
  surpriseAvailable: boolean;
  confirmedPostRelease: boolean;
};

export function parseMetricValue(raw: string | null): number | null {
  if (raw === null || raw === undefined) return null;
  let cleaned = String(raw).replace(/%/g, '').replace(/,/g, '').trim();
  if (!cleaned || cleaned === '-' || cleaned.toLowerCase() === 'n/a') return null;
  const suffix = cleaned.slice(-1).toUpperCase();
  if (suffix === 'K' || suffix === 'M' || suffix === 'B') {
    const base = Number(cleaned.slice(0, -1));
    if (!Number.isFinite(base)) return null;
    const mult = suffix === 'K' ? 1_000 : suffix === 'M' ? 1_000_000 : 1_000_000_000;
    return base * mult;
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function evaluateFundamental(input: FundamentalInput): FundamentalResult {
  const eventType = classifyNewsEventType(input.event);
  const actual = parseMetricValue(input.actual);
  const forecast = parseMetricValue(input.forecast);

  if (eventType === 'FOMC' || /speech|statement|minutes/i.test(input.event)) {
    if (input.fomcTone === 'HAWKISH') {
      return {
        bias: 'BEARISH',
        goldDirection: 'GOLD_BEARISH',
        surpriseScore: 55,
        explanation: input.fomcToneNote ?? 'FOMC language read as hawkish for USD / yields.',
        surpriseAvailable: true,
        confirmedPostRelease: Boolean(input.actual),
      };
    }
    if (input.fomcTone === 'DOVISH') {
      return {
        bias: 'BULLISH',
        goldDirection: 'GOLD_BULLISH',
        surpriseScore: 55,
        explanation: input.fomcToneNote ?? 'FOMC language read as dovish for gold.',
        surpriseAvailable: true,
        confirmedPostRelease: Boolean(input.actual),
      };
    }
    return {
      bias: 'NEUTRAL',
      goldDirection: 'GOLD_NEUTRAL',
      surpriseScore: 0,
      explanation: input.fomcToneNote ?? 'FOMC/speech: no reliable text tone — neutral.',
      surpriseAvailable: false,
      confirmedPostRelease: false,
    };
  }

  if (actual === null) {
    const importanceNote =
      input.importance === 'HIGH'
        ? 'High-impact event pending — no post-release directional read without actual data.'
        : 'Awaiting release; preliminary importance only.';
    return {
      bias: 'NEUTRAL',
      goldDirection: 'GOLD_NEUTRAL',
      surpriseScore: importanceOnlyScore(input.importance),
      explanation: importanceNote,
      surpriseAvailable: false,
      confirmedPostRelease: false,
    };
  }

  if (forecast === null) {
    return {
      bias: 'NEUTRAL',
      goldDirection: 'GOLD_NEUTRAL',
      surpriseScore: 20,
      explanation: 'Actual released but forecast missing — cannot score surprise safely.',
      surpriseAvailable: false,
      confirmedPostRelease: false,
    };
  }

  const delta = actual - forecast;
  const surprisePct = forecast !== 0 ? Math.abs(delta / forecast) : Math.abs(delta);
  const surpriseScore = Math.min(100, Math.round(surprisePct * 400 + (input.importance === 'HIGH' ? 20 : 10)));

  const inverse = isInverseIndicator(input.event);
  const usdUp = delta > 0;
  const usdDown = delta < 0;
  let bias: ImpactBias = 'NEUTRAL';
  let goldDirection: GoldDirection = 'GOLD_NEUTRAL';

  if (Math.abs(delta) < 1e-9) {
    bias = 'NEUTRAL';
    goldDirection = 'GOLD_NEUTRAL';
  } else if (eventType === 'CPI' || /\bppi\b/i.test(input.event) || /\bpce\b/i.test(input.event)) {
    if (usdUp) {
      bias = 'BEARISH';
      goldDirection = 'GOLD_BEARISH';
    } else {
      bias = 'BULLISH';
      goldDirection = 'GOLD_BULLISH';
    }
  } else if (eventType === 'NFP' || /retail sales/i.test(input.event) || /ism manufacturing/i.test(input.event)) {
    if (usdUp) {
      bias = 'BEARISH';
      goldDirection = 'GOLD_BEARISH';
    } else {
      bias = 'BULLISH';
      goldDirection = 'GOLD_BULLISH';
    }
  } else if (inverse) {
    if (usdUp) {
      bias = 'BULLISH';
      goldDirection = 'GOLD_BULLISH';
    } else {
      bias = 'BEARISH';
      goldDirection = 'GOLD_BEARISH';
    }
  } else if (usdUp) {
    bias = 'BEARISH';
    goldDirection = 'GOLD_BEARISH';
  } else if (usdDown) {
    bias = 'BULLISH';
    goldDirection = 'GOLD_BULLISH';
  }

  const directionPhrase =
    goldDirection === 'GOLD_BULLISH'
      ? 'Bullish gold bias'
      : goldDirection === 'GOLD_BEARISH'
        ? 'Bearish gold bias'
        : 'Neutral gold bias';

  return {
    bias,
    goldDirection,
    surpriseScore,
    explanation: `${directionPhrase} — actual ${actual} vs forecast ${forecast} (${inverse ? 'inverse indicator' : 'standard'}).`,
    surpriseAvailable: true,
    confirmedPostRelease: true,
  };
}

function isInverseIndicator(event: string): boolean {
  const n = event.toLowerCase();
  return /unemployment|jobless claims/i.test(n);
}

function importanceOnlyScore(importance: FundamentalInput['importance']): number {
  if (importance === 'HIGH') return 35;
  if (importance === 'MEDIUM') return 22;
  return 12;
}