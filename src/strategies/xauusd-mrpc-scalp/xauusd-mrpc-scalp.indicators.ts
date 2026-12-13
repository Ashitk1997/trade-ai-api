import { PriceBar } from '../strategy.types';
import { emaSeries, rsiSeries } from '../chart-data.builder';

export { emaSeries, rsiSeries };

function wilder(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function atrSeries(bars: PriceBar[], period: number): Array<number | null> {
  const tr = bars.map((bar, index) => {
    if (index === 0) return bar.high - bar.low;
    const prevClose = bars[index - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
  });
  return wilder(tr, period);
}

export function adxSeries(bars: PriceBar[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length < period * 2 + 1) return out;
  const tr = new Array(bars.length).fill(0);
  const plus = new Array(bars.length).fill(0);
  const minus = new Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i += 1) {
    const up = bars[i].high - bars[i - 1].high;
    const down = bars[i - 1].low - bars[i].low;
    plus[i] = up > down && up > 0 ? up : 0;
    minus[i] = down > up && down > 0 ? down : 0;
    const prevClose = bars[i - 1].close;
    tr[i] = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose),
    );
  }
  let smTr = 0;
  let smPlus = 0;
  let smMinus = 0;
  for (let i = 1; i <= period; i += 1) {
    smTr += tr[i];
    smPlus += plus[i];
    smMinus += minus[i];
  }
  const dx: Array<number | null> = new Array(bars.length).fill(null);
  const writeDx = (index: number) => {
    if (smTr <= 0) {
      dx[index] = 0;
      return;
    }
    const plusDi = (100 * smPlus) / smTr;
    const minusDi = (100 * smMinus) / smTr;
    const sum = plusDi + minusDi;
    dx[index] = sum === 0 ? 0 : (100 * Math.abs(plusDi - minusDi)) / sum;
  };
  writeDx(period);
  for (let i = period + 1; i < bars.length; i += 1) {
    smTr = smTr - smTr / period + tr[i];
    smPlus = smPlus - smPlus / period + plus[i];
    smMinus = smMinus - smMinus / period + minus[i];
    writeDx(i);
  }
  let adx = 0;
  let seeded = false;
  for (let i = period; i < bars.length; i += 1) {
    const d = dx[i];
    if (d === null || !Number.isFinite(d)) continue;
    if (!seeded) {
      let s = 0;
      let c = 0;
      for (let j = period; j <= i; j += 1) {
        if (dx[j] !== null) {
          s += dx[j]!;
          c += 1;
        }
      }
      if (c < period) continue;
      adx = s / c;
      seeded = true;
      out[i] = adx;
      continue;
    }
    adx = (adx * (period - 1) + d) / period;
    out[i] = adx;
  }
  return out;
}

export function bollingerBands(
  closes: number[],
  period: number,
  stdevMult: number,
): { mid: Array<number | null>; upper: Array<number | null>; lower: Array<number | null> } {
  const mid: Array<number | null> = new Array(closes.length).fill(null);
  const upper: Array<number | null> = new Array(closes.length).fill(null);
  const lower: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i += 1) {
    const window = closes.slice(i - period + 1, i + 1);
    const mean = window.reduce((a, b) => a + b, 0) / window.length;
    const variance = window.reduce((a, b) => a + (b - mean) ** 2, 0) / window.length;
    const stdev = Math.sqrt(variance);
    mid[i] = mean;
    upper[i] = mean + stdevMult * stdev;
    lower[i] = mean - stdevMult * stdev;
  }
  return { mid, upper, lower };
}

export function swingLevels(bars: PriceBar[], left: number, right: number): { supports: number[]; resistances: number[] } {
  const supports: number[] = [];
  const resistances: number[] = [];
  const wing = Math.max(1, left);
  const confirm = Math.max(1, right);
  for (let i = wing; i < bars.length - confirm; i += 1) {
    let high = true;
    let low = true;
    for (let j = i - wing; j <= i + confirm; j += 1) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) high = false;
      if (bars[j].low <= bars[i].low) low = false;
    }
    if (high) resistances.push(bars[i].high);
    if (low) supports.push(bars[i].low);
  }
  return { supports, resistances };
}