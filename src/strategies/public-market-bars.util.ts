import { MT5_TF } from './mt5-timeframes';
import type { PriceBar } from './strategy.types';

/** Public data has no multi-hour candles: these are built from this many 60m bars. */
export const PUBLIC_HOURLY_AGGREGATION: Readonly<Record<number, number>> = {
  [MT5_TF.H2]: 2,
  [MT5_TF.H3]: 3,
  [MT5_TF.H4]: 4,
  [MT5_TF.H6]: 6,
  [MT5_TF.H8]: 8,
  [MT5_TF.H12]: 12,
};

export function yahooSymbolForMt5(symbol: string): string {
  const compact = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (compact === 'XAUUSD' || compact === 'GOLD') return 'GC=F';
  if (compact === 'XAGUSD' || compact === 'SILVER') return 'SI=F';
  if (compact === 'BTCUSD') return 'BTC-USD';
  if (compact === 'ETHUSD') return 'ETH-USD';
  if (compact.length === 6) return `${compact}=X`;
  return compact;
}

export function yahooIntervalAndRange(timeframe: number, maxBars: number): { interval: string; range: string } {
  if (timeframe === 1 || timeframe === 16385) {
    if (timeframe === 16385) return { interval: '60m', range: maxBars > 400 ? '3mo' : '1mo' };
    return { interval: '1m', range: '1d' };
  }
  if (timeframe === 5) return { interval: '5m', range: maxBars > 600 ? '1mo' : '5d' };
  if (timeframe === 15) return { interval: '15m', range: maxBars > 500 ? '1mo' : '5d' };
  if (timeframe === 30) return { interval: '30m', range: '1mo' };
  if (timeframe === 60) return { interval: '60m', range: '3mo' };
  if (PUBLIC_HOURLY_AGGREGATION[timeframe]) return { interval: '60m', range: '6mo' };
  if (timeframe === 240) return { interval: '60m', range: '1y' };
  if (timeframe === MT5_TF.D1 || timeframe === 1440) return { interval: '1d', range: '2y' };
  if (timeframe === MT5_TF.W1) return { interval: '1wk', range: '10y' };
  if (timeframe === MT5_TF.MN1) return { interval: '1mo', range: 'max' };
  if (timeframe >= 1 && timeframe <= 1440) {
    if (timeframe <= 5) return { interval: '5m', range: '5d' };
    if (timeframe <= 15) return { interval: '15m', range: '1mo' };
    if (timeframe <= 60) return { interval: '60m', range: '3mo' };
    return { interval: '1d', range: '1y' };
  }
  return { interval: '5m', range: '5d' };
}

export function aggregateBars(bars: PriceBar[], factor: number): PriceBar[] {
  if (factor <= 1) return bars;
  const out: PriceBar[] = [];
  for (let i = 0; i < bars.length; i += factor) {
    const chunk = bars.slice(i, i + factor);
    if (!chunk.length) continue;
    out.push({
      time: chunk[0].time,
      open: chunk[0].open,
      high: Math.max(...chunk.map((b) => b.high)),
      low: Math.min(...chunk.map((b) => b.low)),
      close: chunk[chunk.length - 1].close,
    });
  }
  return out;
}

/** The largest Yahoo candle that builds `periodSec`, with how far back it goes and how much one call may ask for. */
export function yahooBaseInterval(periodSec: number, ageSec: number): { interval: string; maxDays: number; daysPerCall: number } {
  if (periodSec >= 86_400 && ageSec > 729 * 86_400) return { interval: '1d', maxDays: 7_300, daysPerCall: 7_300 };
  if (periodSec % 3_600 === 0) return { interval: '60m', maxDays: 729, daysPerCall: 729 };
  for (const minutes of [30, 15, 5]) {
    if (periodSec % (minutes * 60) === 0) return { interval: `${minutes}m`, maxDays: 59, daysPerCall: 59 };
  }
  return { interval: '1m', maxDays: 29, daysPerCall: 7 };
}
