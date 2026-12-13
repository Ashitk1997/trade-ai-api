export function sma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / period;
}

export function rsi(closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function atr(highs: number[], lows: number[], closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = closes.length - period; i < closes.length; i++) {
    const h = highs[i];
    const l = lows[i];
    const prev = closes[i - 1];
    trs.push(Math.max(h - l, Math.abs(h - prev), Math.abs(l - prev)));
  }
  return trs.reduce((a, b) => a + b, 0) / trs.length;
}

/** Map RSI/trend to -50..+50 bias */
export function technicalBiasFromCloses(closes: number[]): number {
  if (closes.length < 5) return 0;
  const r = rsi(closes);
  const maFast = sma(closes, 10);
  const maSlow = sma(closes, 20);
  const last = closes[closes.length - 1];
  let bias = 0;
  if (r != null) bias += (r - 50) / 2;
  if (maFast != null && maSlow != null) {
    if (last > maFast && maFast > maSlow) bias += 15;
    else if (last < maFast && maFast < maSlow) bias -= 15;
    else if (last > maSlow) bias += 5;
    else bias -= 5;
  }
  return Math.max(-50, Math.min(50, bias));
}

/**
 * RSI/MA bias plus short-term momentum vs ATR (so fast moves score higher on that timeframe).
 */
export function technicalBiasFromCandles(
  closes: number[],
  highs?: number[],
  lows?: number[],
): number {
  let bias = technicalBiasFromCloses(closes);
  if (closes.length < 6 || !highs?.length || !lows?.length || highs.length !== closes.length) {
    return bias;
  }
  const a = atr(highs, lows, closes);
  if (a == null || a <= 0) return bias;
  const move = closes[closes.length - 1] - closes[closes.length - 4];
  const ratio = move / a;
  if (Math.abs(ratio) >= 0.85) {
    const bump = Math.max(-22, Math.min(22, ratio * 14));
    bias += bump;
  }
  return Math.max(-50, Math.min(50, bias));
}