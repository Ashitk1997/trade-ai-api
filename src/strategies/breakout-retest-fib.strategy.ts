import { dateFormat } from './date-format.util';
import { capStopLossPointsDistance } from './stop-loss-cap.util';
import { priceDigits } from './chart-trade-levels.util';
import { BacktestTrade, PriceBar, StrategyParams, TradeSignal } from './strategy.types';

export interface BreakoutRetestFibParams {
  rangeLookback: number;
  atrPeriod: number;
  zoneAtr: number;
  retestWindow: number;
  stopLossPoints: number;
  fibPivotBars: number;
  fibTp1Level: number;
  fibTp2Level: number;
  fibTp3Level: number;
  maxTradesPerDay: number;
}

export interface BreakoutRetestFibSetup {
  side: 'BUY' | 'SELL';
  breakoutTime: number;
  signalTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  rangeHigh: number;
  rangeLow: number;
  swingHigh: number;
  swingLow: number;
  reason: string;
}

interface PendingBreakout {
  side: 'BUY' | 'SELL';
  level: number;
  rangeHigh: number;
  rangeLow: number;
  swingHigh: number;
  swingLow: number;
  expireIndex: number;
  breakoutIndex: number;
}

function roundPx(symbol: string, value: number): number {
  const factor = 10 ** priceDigits(symbol);
  return Math.round(value * factor) / factor;
}

function atrSeries(bars: PriceBar[], period: number): Array<number | null> {
  const tr = bars.map((bar, index) => {
    if (index === 0) return bar.high - bar.low;
    const prevClose = bars[index - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
  });
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length < period || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += tr[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < tr.length; i += 1) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function resolveBreakoutRetestFibParams(params: StrategyParams | Record<string, number>): BreakoutRetestFibParams {
  const read = (key: keyof BreakoutRetestFibParams, fallback: number) => {
    const value = params[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    rangeLookback: Math.max(3, Math.floor(read('rangeLookback', 20))),
    atrPeriod: Math.max(2, Math.floor(read('atrPeriod', 14))),
    zoneAtr: Math.max(0.02, read('zoneAtr', 0.25)),
    retestWindow: Math.max(1, Math.floor(read('retestWindow', 8))),
    stopLossPoints: Math.max(0.1, read('stopLossPoints', 10)),
    fibPivotBars: Math.max(1, Math.floor(read('fibPivotBars', 2))),
    fibTp1Level: Math.max(0.05, read('fibTp1Level', 0.382)),
    fibTp2Level: Math.max(0.05, read('fibTp2Level', 0.618)),
    fibTp3Level: Math.max(0.05, read('fibTp3Level', 1)),
    maxTradesPerDay: Math.max(1, Math.floor(read('maxTradesPerDay', 10))),
  };
}

function rangeBefore(bars: PriceBar[], index: number, lookback: number): { high: number; low: number } | null {
  if (index < lookback) return null;
  let high = -Infinity;
  let low = Infinity;
  for (let i = index - lookback; i < index; i += 1) {
    high = Math.max(high, bars[i].high);
    low = Math.min(low, bars[i].low);
  }
  return high > low ? { high, low } : null;
}

function retestConfirmed(bar: PriceBar, pending: PendingBreakout, zone: number): boolean {
  if (pending.side === 'BUY') {
    const touched = bar.low <= pending.level + zone;
    const held = bar.close > pending.level;
    return touched && held && bar.close > bar.open;
  }
  const touched = bar.high >= pending.level - zone;
  const held = bar.close < pending.level;
  return touched && held && bar.close < bar.open;
}

function breakoutFailed(bar: PriceBar, pending: PendingBreakout): boolean {
  return pending.side === 'BUY' ? bar.close < pending.level : bar.close > pending.level;
}

function istDateKey(unixSec: number): string {
  return dateFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(unixSec * 1000));
}

function clusterLevels(symbol: string, levels: number[], tolerance: number): number[] {
  if (!levels.length) return [];
  const sorted = [...levels].sort((a, b) => a - b);
  const out: number[] = [];
  let bucket: number[] = [sorted[0]];
  const flush = () => {
    const mean = bucket.reduce((sum, v) => sum + v, 0) / bucket.length;
    out.push(roundPx(symbol, mean));
  };
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] - bucket[0] <= tolerance) bucket.push(sorted[i]);
    else {
      flush();
      bucket = [sorted[i]];
    }
  }
  flush();
  return out;
}

/** Local swing highs (resistance) / swing lows (support) in [fromIndex, toIndex]. */
export function swingPivots(
  bars: PriceBar[],
  fromIndex: number,
  toIndex: number,
  pivot: number,
  side: 'resistance' | 'support',
): number[] {
  const left = pivot;
  const right = pivot;
  const start = Math.max(fromIndex, left);
  const end = Math.min(toIndex, bars.length - 1 - right);
  const out: number[] = [];
  for (let i = start; i <= end; i += 1) {
    let ok = true;
    for (let j = 1; j <= left; j += 1) {
      if (side === 'resistance') {
        if (bars[i].high <= bars[i - j].high) ok = false;
      } else if (bars[i].low >= bars[i - j].low) ok = false;
    }
    for (let j = 1; j <= right; j += 1) {
      if (side === 'resistance') {
        if (bars[i].high <= bars[i + j].high) ok = false;
      } else if (bars[i].low >= bars[i + j].low) ok = false;
    }
    if (ok) out.push(side === 'resistance' ? bars[i].high : bars[i].low);
  }
  return out;
}

export function structureLevelsForBreakout(
  bars: PriceBar[],
  fromIndex: number,
  toIndex: number,
  side: 'BUY' | 'SELL',
  reference: number,
  symbol: string,
  tolerance: number,
  pivot: number,
): number[] {
  const kind = side === 'BUY' ? 'resistance' : 'support';
  const pivots = swingPivots(bars, fromIndex, toIndex, pivot, kind);
  const samples = bars.slice(fromIndex, toIndex + 1).map((row) => (kind === 'resistance' ? row.high : row.low));
  const clustered = clusterLevels(symbol, [...pivots, ...samples], tolerance);
  if (side === 'BUY') {
    return clustered.filter((price) => price > reference + tolerance * 0.5).sort((a, b) => a - b);
  }
  return clustered.filter((price) => price < reference - tolerance * 0.5).sort((a, b) => b - a);
}

function fibRatioTargets(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  swingLow: number,
  swingHigh: number,
  params: BreakoutRetestFibParams,
) {
  const move = Math.max(swingHigh - swingLow, 0.01);
  const entryPx = roundPx(symbol, entry);
  const slPts = capStopLossPointsDistance(params.stopLossPoints);
  const stopLoss = side === 'BUY' ? roundPx(symbol, entryPx - slPts) : roundPx(symbol, entryPx + slPts);
  if (side === 'BUY') {
    const retr = [
      swingLow + move * params.fibTp1Level,
      swingLow + move * params.fibTp2Level,
      swingHigh,
    ].map((price) => roundPx(symbol, price));
    const above = retr.filter((price) => price > entryPx + 0.005);
    if (above.length >= 3) {
      return {
        entry: entryPx,
        stopLoss,
        takeProfit1: above[0],
        takeProfit2: above[1],
        takeProfit3: above[2],
        move,
      };
    }
    const span = Math.max(swingHigh - entryPx, move * 0.1);
    return {
      entry: entryPx,
      stopLoss,
      takeProfit1: roundPx(symbol, entryPx + span * params.fibTp1Level),
      takeProfit2: roundPx(symbol, entryPx + span * params.fibTp2Level),
      takeProfit3: roundPx(symbol, swingHigh),
      move,
    };
  }
  const retr = [
    swingHigh - move * params.fibTp1Level,
    swingHigh - move * params.fibTp2Level,
    swingLow,
  ].map((price) => roundPx(symbol, price));
  const below = retr.filter((price) => price < entryPx - 0.005);
  if (below.length >= 3) {
    return {
      entry: entryPx,
      stopLoss,
      takeProfit1: below[0],
      takeProfit2: below[1],
      takeProfit3: below[2],
      move,
    };
  }
  const span = Math.max(entryPx - swingLow, move * 0.1);
  return {
    entry: entryPx,
    stopLoss,
    takeProfit1: roundPx(symbol, entryPx - span * params.fibTp1Level),
    takeProfit2: roundPx(symbol, entryPx - span * params.fibTp2Level),
    takeProfit3: roundPx(symbol, swingLow),
    move,
  };
}

function ensureOrderedTargets(symbol: string, side: 'BUY' | 'SELL', tps: [number, number, number]): [number, number, number] {
  const step = 0.01;
  const out = [...tps] as [number, number, number];
  if (side === 'BUY') {
    if (out[1] <= out[0]) out[1] = roundPx(symbol, out[0] + step);
    if (out[2] <= out[1]) out[2] = roundPx(symbol, out[1] + step);
  } else {
    if (out[1] >= out[0]) out[1] = roundPx(symbol, out[0] - step);
    if (out[2] >= out[1]) out[2] = roundPx(symbol, out[1] - step);
  }
  return out;
}

function tradeLevelsFromStructure(
  symbol: string,
  side: 'BUY' | 'SELL',
  entry: number,
  anchorLow: number,
  anchorHigh: number,
  structure: number[],
  params: BreakoutRetestFibParams,
) {
  const entryPx = roundPx(symbol, entry);
  const slPts = capStopLossPointsDistance(params.stopLossPoints);
  const stopLoss = side === 'BUY' ? roundPx(symbol, entryPx - slPts) : roundPx(symbol, entryPx + slPts);
  const ordered = side === 'BUY'
    ? structure.filter((price) => price > entryPx).sort((a, b) => a - b)
    : structure.filter((price) => price < entryPx).sort((a, b) => b - a);

  const pack = (tp1: number, tp2: number, tp3: number, low: number, high: number) => {
    const [a, b, c] = ensureOrderedTargets(symbol, side, [tp1, tp2, tp3]);
    return {
      entry: entryPx,
      stopLoss,
      takeProfit1: a,
      takeProfit2: b,
      takeProfit3: c,
      swingLow: low,
      swingHigh: high,
    };
  };

  if (ordered.length >= 3) {
    return pack(ordered[0], ordered[1], ordered[2], anchorLow, anchorHigh);
  }
  if (ordered.length >= 1) {
    const lastRes = ordered.at(-1)!;
    const high = side === 'BUY' ? Math.max(anchorHigh, lastRes) : anchorHigh;
    const low = side === 'SELL' ? Math.min(anchorLow, lastRes) : anchorLow;
    const fib = fibRatioTargets(symbol, side, entry, low, high, params);
    if (ordered.length >= 2) {
      return pack(ordered[0], ordered[1], fib.takeProfit3, low, high);
    }
    return pack(fib.takeProfit1, fib.takeProfit2, fib.takeProfit3, low, high);
  }
  const fib = fibRatioTargets(symbol, side, entry, anchorLow, anchorHigh, params);
  return pack(fib.takeProfit1, fib.takeProfit2, fib.takeProfit3, anchorLow, anchorHigh);
}

function exitTime(bars: PriceBar[], entryIndex: number, setup: BreakoutRetestFibSetup): number {
  for (let i = entryIndex; i < bars.length; i += 1) {
    const bar = bars[i];
    const stop = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
    const target = setup.side === 'BUY' ? bar.high >= setup.takeProfit1 : bar.low <= setup.takeProfit1;
    if (stop || target) return bar.time;
  }
  return bars.at(-1)?.time ?? setup.entryTime;
}

export function scanBreakoutRetestFibSetups(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  symbol = 'XAUUSD',
): BreakoutRetestFibSetup[] {
  const params = resolveBreakoutRetestFibParams(paramsInput);
  const atr = atrSeries(bars, params.atrPeriod);
  const warmup = Math.max(params.rangeLookback, params.atrPeriod) + 2;
  if (bars.length < warmup + 3) return [];

  const setups: BreakoutRetestFibSetup[] = [];
  const dayCounts = new Map<string, number>();
  let busyUntil = -1;
  let pending: PendingBreakout | null = null;

  const canTrade = (time: number) => (dayCounts.get(istDateKey(time)) ?? 0) < params.maxTradesPerDay;
  const markTrade = (time: number) => {
    const key = istDateKey(time);
    dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
  };

  for (let i = warmup; i < bars.length - 1; i += 1) {
    const bar = bars[i];
    if (bar.time <= busyUntil) continue;
    const atrNow = atr[i] ?? atr[i - 1] ?? 0;
    const zone = Math.max(atrNow * params.zoneAtr, 0.01);

    if (pending && i > pending.breakoutIndex) {
      if (i > pending.expireIndex) {
        pending = null;
      } else if (retestConfirmed(bar, pending, zone) && canTrade(bars[i + 1].time)) {
        const pb = pending;
        const entryBar = bars[i + 1];
        const afterBreakout = structureLevelsForBreakout(
          bars,
          pb.breakoutIndex,
          i,
          pb.side,
          pb.level,
          symbol,
          zone,
          params.fibPivotBars,
        );
        const histFrom = Math.max(0, pb.breakoutIndex - params.rangeLookback * 2);
        const beforeBreakout =
          pb.breakoutIndex > histFrom
            ? structureLevelsForBreakout(
              bars,
              histFrom,
              pb.breakoutIndex - 1,
              pb.side,
              pb.level,
              symbol,
              zone,
              params.fibPivotBars,
            )
            : [];
        const structure = pb.side === 'BUY'
          ? clusterLevels(symbol, [...afterBreakout, ...beforeBreakout], zone)
            .filter((price) => price > pb.level + zone * 0.5)
            .sort((a, b) => a - b)
          : clusterLevels(symbol, [...afterBreakout, ...beforeBreakout], zone)
            .filter((price) => price < pb.level - zone * 0.5)
            .sort((a, b) => b - a);
        const swingLow = pb.side === 'BUY'
          ? pb.swingLow
          : (structure.at(-1) ?? pb.swingLow);
        const swingHigh = pb.side === 'BUY'
          ? (structure.at(-1) ?? pb.swingHigh)
          : pb.swingHigh;
        const trade = tradeLevelsFromStructure(
          symbol,
          pb.side,
          entryBar.open,
          swingLow,
          swingHigh,
          structure,
          params,
        );
        const structNote = pb.side === 'BUY'
          ? `resistances → Fib to ${trade.swingHigh.toFixed(2)}`
          : `supports → Fib to ${trade.swingLow.toFixed(2)}`;
        setups.push({
          side: pb.side,
          breakoutTime: bars[pb.breakoutIndex].time,
          signalTime: bar.time,
          entryTime: entryBar.time,
          entryPrice: trade.entry,
          stopLoss: trade.stopLoss,
          takeProfit1: trade.takeProfit1,
          takeProfit2: trade.takeProfit2,
          takeProfit3: trade.takeProfit3,
          rangeHigh: pb.rangeHigh,
          rangeLow: pb.rangeLow,
          swingHigh: trade.swingHigh,
          swingLow: trade.swingLow,
          reason: pb.side === 'BUY'
            ? `M15 breakout retest BUY above ${pb.level.toFixed(2)}. ${structNote} (${structure.length} lvl). TP1–TP3 from levels / 38.2–61.8–100%. SL ${params.stopLossPoints} pts.`
            : `M15 breakout retest SELL below ${pb.level.toFixed(2)}. ${structNote} (${structure.length} lvl). TP1–TP3 from levels / 38.2–61.8–100%. SL ${params.stopLossPoints} pts.`,
        });
        markTrade(entryBar.time);
        busyUntil = exitTime(bars, i + 1, setups.at(-1)!);
        pending = null;
        continue;
      } else if (breakoutFailed(bar, pending)) {
        pending = null;
      }
    }

    if (pending) continue;
    const range = rangeBefore(bars, i, params.rangeLookback);
    if (!range) continue;

    if (bar.close > range.high) {
      pending = {
        side: 'BUY',
        level: range.high,
        rangeHigh: range.high,
        rangeLow: range.low,
        swingLow: range.low,
        swingHigh: bar.high,
        breakoutIndex: i,
        expireIndex: i + params.retestWindow,
      };
    } else if (bar.close < range.low) {
      pending = {
        side: 'SELL',
        level: range.low,
        rangeHigh: range.high,
        rangeLow: range.low,
        swingHigh: range.high,
        swingLow: bar.low,
        breakoutIndex: i,
        expireIndex: i + params.retestWindow,
      };
    }
  }

  return setups;
}

export function simulateBreakoutRetestFibTrades(
  bars: PriceBar[],
  setups: BreakoutRetestFibSetup[],
  exitTarget: 'tp1' | 'tp2' | 'tp3' = 'tp1',
): BacktestTrade[] {
  const targetKey = exitTarget === 'tp3' ? 'takeProfit3' : exitTarget === 'tp2' ? 'takeProfit2' : 'takeProfit1';
  return setups.map((setup) => {
    const target = setup[targetKey];
    let exitTimeAt = setup.entryTime;
    let exitPrice = setup.entryPrice;
    const start = bars.findIndex((bar) => bar.time >= setup.entryTime);
    for (let i = Math.max(start, 0); i < bars.length; i += 1) {
      const bar = bars[i];
      if (bar.time < setup.entryTime) continue;
      const stopHit = setup.side === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
      const targetHit = setup.side === 'BUY' ? bar.high >= target : bar.low <= target;
      if (stopHit || targetHit) {
        exitTimeAt = bar.time;
        exitPrice = stopHit ? setup.stopLoss : target;
        break;
      }
    }
    if (exitPrice === setup.entryPrice && bars.length > 0) {
      const last = bars.at(-1)!;
      exitTimeAt = last.time;
      exitPrice = last.close;
    }
    const points = setup.side === 'BUY' ? exitPrice - setup.entryPrice : setup.entryPrice - exitPrice;
    return {
      side: setup.side,
      entryTime: setup.entryTime,
      entryPrice: setup.entryPrice,
      exitTime: exitTimeAt,
      exitPrice,
      points,
    };
  });
}

const FIB_RATIOS = [
  { ratio: 0, label: '0', tone: 'ext' as const, color: '#9e9e9e' },
  { ratio: 0.236, label: '0.236', tone: 'primary' as const, color: '#ff9800' },
  { ratio: 0.382, label: '0.382', tone: 'primary' as const, color: '#ff9800' },
  { ratio: 0.5, label: '0.5', tone: 'mid' as const, color: '#66bb6a' },
  { ratio: 0.618, label: '0.618', tone: 'golden' as const, color: '#e040fb' },
  { ratio: 0.786, label: '0.786', tone: 'primary' as const, color: '#42a5f5' },
  { ratio: 1, label: '1', tone: 'ext' as const, color: '#9e9e9e' },
];

export interface ChartFibLevel {
  ratio: number;
  price: number;
  label: string;
  tone: 'primary' | 'golden' | 'mid' | 'ext';
  color: string;
}

export interface ChartFibZone {
  id: string;
  fromTime: number;
  toTime: number;
  top: number;
  bottom: number;
  fill: string;
  border: string;
  label?: string;
}

export interface ChartFibDrawing {
  anchorTime: number;
  endTime: number;
  swingHigh: number;
  swingLow: number;
  levels: ChartFibLevel[];
  zones: ChartFibZone[];
  side?: 'BUY' | 'SELL';
  breakoutLevel?: number;
  entryPrice?: number;
  stopLoss?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
}

function fibPriceAt(swingHigh: number, swingLow: number, ratio: number): number {
  return swingHigh - (swingHigh - swingLow) * ratio;
}

function buildFibDrawing(input: {
  anchorTime: number;
  endTime: number;
  swingHigh: number;
  swingLow: number;
  side: 'BUY' | 'SELL';
  breakoutLevel: number;
  zoneHalf: number;
  setup?: Pick<
    BreakoutRetestFibSetup,
    'entryPrice' | 'stopLoss' | 'takeProfit1' | 'takeProfit2' | 'takeProfit3'
  >;
}): ChartFibDrawing {
  const { swingHigh, swingLow, anchorTime, endTime, side, breakoutLevel, zoneHalf } = input;
  const levels: ChartFibLevel[] = FIB_RATIOS.map((row) => ({
    ratio: row.ratio,
    label: row.label,
    tone: row.tone,
    color: row.color,
    price: fibPriceAt(swingHigh, swingLow, row.ratio),
  }));
  const zones: ChartFibZone[] = [
    {
      id: 'fib-golden',
      fromTime: anchorTime,
      toTime: endTime,
      top: fibPriceAt(swingHigh, swingLow, 0.544),
      bottom: fibPriceAt(swingHigh, swingLow, 0.69),
      fill: 'rgba(224, 64, 251, 0.16)',
      border: 'rgba(224, 64, 251, 0.55)',
      label: '0.618',
    },
    {
      id: 'fib-382',
      fromTime: anchorTime,
      toTime: endTime,
      top: fibPriceAt(swingHigh, swingLow, 0.34),
      bottom: fibPriceAt(swingHigh, swingLow, 0.42),
      fill: 'rgba(255, 152, 0, 0.18)',
      border: 'rgba(255, 152, 0, 0.5)',
      label: '0.382',
    },
    {
      id: 'fib-retest',
      fromTime: anchorTime,
      toTime: endTime,
      top: breakoutLevel + zoneHalf,
      bottom: breakoutLevel - zoneHalf,
      fill: side === 'BUY' ? 'rgba(255, 152, 0, 0.22)' : 'rgba(255, 87, 34, 0.22)',
      border: 'rgba(255, 167, 38, 0.65)',
      label: 'Breakout retest',
    },
  ];
  return {
    anchorTime,
    endTime,
    swingHigh,
    swingLow,
    levels,
    zones,
    side,
    breakoutLevel,
    entryPrice: input.setup?.entryPrice,
    stopLoss: input.setup?.stopLoss,
    takeProfit1: input.setup?.takeProfit1,
    takeProfit2: input.setup?.takeProfit2,
    takeProfit3: input.setup?.takeProfit3,
  };
}

export function resolveChartFibDrawing(
  bars: PriceBar[],
  paramsInput: StrategyParams,
  setups: BreakoutRetestFibSetup[],
): ChartFibDrawing | null {
  const params = resolveBreakoutRetestFibParams(paramsInput);
  const endTime = bars.at(-1)?.time ?? 0;
  if (!bars.length || !endTime) return null;

  const atr = atrSeries(bars, params.atrPeriod);
  const atrNow = atr.at(-1) ?? atr.at(-2) ?? 1;
  const zoneHalf = Math.max(atrNow * params.zoneAtr, 0.35);

  const latest = setups.at(-1);
  if (latest) {
    return buildFibDrawing({
      anchorTime: latest.breakoutTime,
      endTime,
      swingHigh: latest.swingHigh,
      swingLow: latest.swingLow,
      side: latest.side,
      breakoutLevel: latest.side === 'BUY' ? latest.rangeHigh : latest.rangeLow,
      zoneHalf,
      setup: latest,
    });
  }

  const warmup = Math.max(params.rangeLookback, params.atrPeriod) + 2;
  for (let i = bars.length - 2; i >= warmup; i -= 1) {
    const range = rangeBefore(bars, i, params.rangeLookback);
    if (!range) continue;
    const bar = bars[i];
    if (bar.close > range.high) {
      return buildFibDrawing({
        anchorTime: bar.time,
        endTime,
        swingHigh: bar.high,
        swingLow: range.low,
        side: 'BUY',
        breakoutLevel: range.high,
        zoneHalf,
      });
    }
    if (bar.close < range.low) {
      return buildFibDrawing({
        anchorTime: bar.time,
        endTime,
        swingHigh: range.high,
        swingLow: bar.low,
        side: 'SELL',
        breakoutLevel: range.low,
        zoneHalf,
      });
    }
  }
  return null;
}

export function latestBreakoutRetestRange(bars: PriceBar[], paramsInput: StrategyParams) {
  const params = resolveBreakoutRetestFibParams(paramsInput);
  for (let i = bars.length - 1; i >= params.rangeLookback; i -= 1) {
    const range = rangeBefore(bars, i, params.rangeLookback);
    if (!range) continue;
    return {
      high: range.high,
      low: range.low,
      fromTime: bars[i - params.rangeLookback].time,
      toTime: bars[i - 1].time,
    };
  }
  return null;
}

export function evaluateBreakoutRetestFibLive(input: {
  symbol: string;
  params: StrategyParams;
  bars: PriceBar[];
}): {
  signal: TradeSignal;
  note?: string;
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
  alertKey?: string;
} {
  const params = resolveBreakoutRetestFibParams(input.params);
  const needed = params.rangeLookback + params.atrPeriod + 5;
  if (input.bars.length < needed) {
    return { signal: 'HOLD', note: 'Breakout + Retest (Fib) is waiting for enough M15 candles.' };
  }
  const setups = scanBreakoutRetestFibSetups(input.bars, input.params, input.symbol);
  const lastBarTime = input.bars.at(-1)?.time ?? 0;
  const last = [...setups].reverse().find((setup) => setup.signalTime === lastBarTime || setup.entryTime === lastBarTime);
  if (!last) {
    return { signal: 'HOLD', note: 'No M15 breakout retest on the latest closed candle.' };
  }
  return {
    signal: last.side,
    alertKey: `BREAKOUT_RETEST_FIB:M15:${last.signalTime}:${last.side}`,
    note: last.reason,
    entryPrice: last.entryPrice,
    stopLoss: last.stopLoss,
    takeProfit: last.takeProfit1,
    takeProfit1: last.takeProfit1,
    takeProfit2: last.takeProfit2,
    takeProfit3: last.takeProfit3,
  };
}
