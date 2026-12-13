import type { CandlestickTimeframe } from '../../candlestick-strategies/candlestick-strategy.types';

/** Upstox v2 historical interval unit + optional aggregation hint. */
export function upstoxIntervalForTimeframe(tf: CandlestickTimeframe): {
  unit: 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
  interval: number;
} {
  switch (tf) {
    case '1M':
      return { unit: 'minutes', interval: 1 };
    case '5M':
      return { unit: 'minutes', interval: 5 };
    case '15M':
      return { unit: 'minutes', interval: 15 };
    case '30M':
      return { unit: 'minutes', interval: 30 };
    case '1H':
      return { unit: 'hours', interval: 1 };
    case '4H':
      return { unit: 'hours', interval: 4 };
    case '1D':
      return { unit: 'days', interval: 1 };
    default:
      return { unit: 'minutes', interval: 15 };
  }
}

export function instrumentDisplayName(instrumentKey: string): string {
  const raw = instrumentKey.trim();
  if (!raw) return 'INSTRUMENT';
  const pipe = raw.split('|');
  return (pipe[1] ?? pipe[0]).trim().toUpperCase().replace(/\s+/g, '_');
}