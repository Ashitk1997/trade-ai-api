import { atr, rsi, sma } from '../common/indicators';

type Bar = { high: number; low: number; close: number; open: number };

export type RawStrategyMatch = {
  name: string;
  side: 'BUY' | 'SELL';
  strength: number;
};

/** Rule-based live detection aligned to journal STRATEGY_NAMES (v1 heuristics). */
export function detectStrategyMatches(candles: Bar[]): RawStrategyMatch[] {
  const out: RawStrategyMatch[] = [];
  if (candles.length < 25) return out;

  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  const closes = candles.map(c => c.close);
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const r = rsi(closes);
  const ma10 = sma(closes, 10);
  const ma20 = sma(closes, 20);
  const a = atr(highs, lows, closes);

  const uptrend = ma10 != null && ma20 != null && ma10 > ma20 && last.close > ma20;
  const downtrend = ma10 != null && ma20 != null && ma10 < ma20 && last.close < ma20;

  if (uptrend && r != null && r >= 38 && r <= 52 && last.close <= (ma10 ?? last.close)) {
    out.push({ name: 'TREND_PULLBACK', side: 'BUY', strength: Math.min(0.92, 0.52 + (52 - r) / 90) });
  }
  if (downtrend && r != null && r >= 48 && r <= 62 && last.close >= (ma10 ?? last.close)) {
    out.push({ name: 'TREND_PULLBACK', side: 'SELL', strength: Math.min(0.92, 0.52 + (r - 48) / 90) });
  }

  const rangeWidth = Math.max(...highs.slice(-20)) - Math.min(...lows.slice(-20));
  const tight = a != null && rangeWidth < a * 4.2;
  if (tight && r != null) {
    if (r <= 32) out.push({ name: 'RANGE_MEAN_REVERSION', side: 'BUY', strength: Math.min(0.9, 0.48 + (32 - r) / 70) });
    if (r >= 68) out.push({ name: 'RANGE_MEAN_REVERSION', side: 'SELL', strength: Math.min(0.9, 0.48 + (r - 68) / 70) });
  }

  const hi20 = Math.max(...highs.slice(-21, -1));
  const lo20 = Math.min(...lows.slice(-21, -1));
  if (prev.close > hi20 && last.close >= hi20 * 0.9985 && last.close <= hi20 * 1.0015) {
    out.push({ name: 'BREAKOUT_RETEST', side: 'BUY', strength: 0.62 });
  }
  if (prev.close < lo20 && last.close <= lo20 * 1.0015 && last.close >= lo20 * 0.9985) {
    out.push({ name: 'BREAKOUT_RETEST', side: 'SELL', strength: 0.62 });
  }

  const lo10 = Math.min(...lows.slice(-11, -1));
  if (last.low < lo10 && last.close > lo10 && last.close > last.open) {
    out.push({ name: 'LIQUIDITY_SWEEP_REVERSAL', side: 'BUY', strength: 0.68 });
  }
  const hi10 = Math.max(...highs.slice(-11, -1));
  if (last.high > hi10 && last.close < hi10 && last.close < last.open) {
    out.push({ name: 'LIQUIDITY_SWEEP_REVERSAL', side: 'SELL', strength: 0.68 });
  }

  const aPrev = atr(highs.slice(0, -5), lows.slice(0, -5), closes.slice(0, -5));
  if (a != null && aPrev != null && a > aPrev * 1.12) {
    if (uptrend) out.push({ name: 'VOLATILITY_EXPANSION', side: 'BUY', strength: 0.52 });
    if (downtrend) out.push({ name: 'VOLATILITY_EXPANSION', side: 'SELL', strength: 0.52 });
  }

  const low5 = Math.min(...lows.slice(-6, -1));
  if (last.low <= low5 * 1.0001 && r != null && r > 44) {
    out.push({ name: 'RSI_MACD_DIVERGENCE', side: 'BUY', strength: 0.48 });
  }
  const high5 = Math.max(...highs.slice(-6, -1));
  if (last.high >= high5 * 0.9999 && r != null && r < 56) {
    out.push({ name: 'RSI_MACD_DIVERGENCE', side: 'SELL', strength: 0.48 });
  }

  if (prev.high < last.low * 0.9997 && uptrend) {
    out.push({ name: 'FVG_ORDER_BLOCK', side: 'BUY', strength: 0.53 });
  }
  if (prev.low > last.high * 1.0003 && downtrend) {
    out.push({ name: 'FVG_ORDER_BLOCK', side: 'SELL', strength: 0.53 });
  }

  const biasBuy = out.filter(m => m.side === 'BUY').length;
  const biasSell = out.filter(m => m.side === 'SELL').length;
  if (biasBuy >= 2 && uptrend) {
    out.push({ name: 'MULTI_TIMEFRAME_CONFLUENCE', side: 'BUY', strength: 0.58 });
  }
  if (biasSell >= 2 && downtrend) {
    out.push({ name: 'MULTI_TIMEFRAME_CONFLUENCE', side: 'SELL', strength: 0.58 });
  }

  return out.sort((a, b) => b.strength - a.strength);
}